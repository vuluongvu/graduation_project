import { Component, HostListener, Input, OnDestroy } from '@angular/core';
import { Api, message } from './api';
import { captureFrame } from './frame';

@Component({
  selector: 'app-camera',
  standalone: true,
  template: `
    <section class="panel">
      <div class="row">
        <h1>Camera trực tiếp</h1>
        @if (session) {
          <button (click)="stop()">Dừng camera</button>
        } @else {
          <button (click)="start(video)">Bật camera</button>
        }
      </div>
      <p>Khi bật, trình duyệt gửi một ảnh đến AI sau mỗi lần xử lý và chờ 4 giây trước lượt tiếp theo. Ảnh không lưu vào lịch sử.</p>
      @if (error) { <p role="alert">{{ error }}</p> }
      <div [class.comparison]="session" [hidden]="!session">
        <figure>
          <figcaption>Trực tiếp</figcaption>
          <video #video muted playsinline autoplay></video>
        </figure>
        <figure>
          <figcaption>Kết quả gần nhất</figcaption>
          @if (result) {
            <img [src]="result" alt="Ảnh nhận diện từ camera" />
            <a [href]="result" download="camera.jpg">Tải ảnh kết quả</a>
          } @else if (session) {
            <p role="status">Đang chờ khung hình đầu tiên…</p>
          }
        </figure>
      </div>
    </section>
  `,
})
export class Camera implements OnDestroy {
  @Input({ required: true }) api!: Api;
  session?: AbortController;
  result = '';
  error = '';
  private timer?: number;
  private stream?: MediaStream;

  async start(video: HTMLVideoElement) {
    if (this.session) return;
    this.error = '';
    this.session = new AbortController();
    const signal = this.session.signal;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 960 } },
        audio: false,
      });
      if (signal.aborted) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      this.stream = stream;
      video.srcObject = stream;
      stream.getVideoTracks()[0].addEventListener('ended', () => this.stop(), { signal });
      await video.play();
      if (!signal.aborted) void this.predict(video, signal);
    } catch {
      if (signal.aborted) return;
      this.stop();
      this.error = 'Không mở được camera. Hãy kiểm tra thiết bị và quyền camera trên localhost hoặc HTTPS.';
    }
  }

  private async predict(video: HTMLVideoElement, signal: AbortSignal) {
    try {
      const frame = await captureFrame(video, 960);
      if (signal.aborted) return;
      const image = await this.api.camera(frame, signal);
      if (signal.aborted) return;
      if (this.result) URL.revokeObjectURL(this.result);
      this.result = URL.createObjectURL(image);
      this.timer = window.setTimeout(() => this.predict(video, signal), 4000);
    } catch (error) {
      if (signal.aborted) return;
      this.stop();
      this.error = message(error);
    }
  }

  @HostListener('document:visibilitychange')
  onVisibilityChange() {
    if (document.hidden) this.stop();
  }

  stop() {
    this.session?.abort();
    this.session = undefined;
    window.clearTimeout(this.timer);
    this.stream?.getTracks().forEach(track => track.stop());
    this.stream = undefined;
    if (this.result) URL.revokeObjectURL(this.result);
    this.result = '';
  }
  ngOnDestroy() {
    this.stop();
  }
}
