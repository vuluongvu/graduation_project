import { DatePipe, PercentPipe } from '@angular/common';
import { Camera } from './camera';
import { captureFrame } from './frame';
import { Component, Input, OnDestroy } from '@angular/core';
import { Api, Detection, validFile, message, labels, waiting } from './api';
@Component({
  selector: 'app-workspace',
  standalone: true,
  imports: [DatePipe, PercentPipe, Camera],
  templateUrl: './workspace.html',
})
export class Workspace implements OnDestroy {
  @Input({ required: true }) api!: Api;
  file?: File;
  preview = '';
  busy = false;
  error = '';
  item?: Detection;
  cameraVisible = false;
  historyVisible = false;
  rows: Detection[] = [];
  page = 1;
  total = 0;
  async history(page = 1) {
    this.reset();
    this.historyVisible = true;
    this.busy = true;
    this.rows = [];
    this.page = page;
    this.total = 0;
    const signal = this.controller.signal;
    try {
      const data = await this.api.history(page, signal);
      if (signal.aborted) return;
      this.rows = data.items;
      this.total = data.total;
    } catch (e) {
      if (!signal.aborted) this.error = message(e);
    } finally {
      if (!signal.aborted) this.busy = false;
    }
  }
  async view(row: Detection) {
    this.reset();
    this.item = row;
    await this.refresh();
  }
  async remove(row: Detection) {
    if (
      this.busy ||
      waiting(row.status) ||
      !confirm('Xóa tệp và kết quả của “' + row.originalName + '”?')
    )
      return;
    const signal = this.controller.signal;
    this.busy = true;
    this.error = '';
    try {
      await this.api.remove(row.id, signal);
      if (!signal.aborted)
        await this.history(
          this.rows.length === 1 && this.page > 1 ? this.page - 1 : this.page,
        );
    } catch (e) {
      if (!signal.aborted) this.error = message(e);
    } finally {
      if (!signal.aborted) this.busy = false;
    }
  }
  private closed = false;
  choose(file?: File) {
    this.clearPreview();
    this.error = '';
    if (!file) return;
    if (!validFile(file)) {
      this.error = 'Hãy chọn tệp JPG, PNG hoặc MP4 không rỗng.';
      return;
    }
    this.file = file;
    this.preview = URL.createObjectURL(file);
  }
  clearPreview() {
    if (this.preview) URL.revokeObjectURL(this.preview);
    this.preview = '';
    this.file = undefined;
  }
  async upload() {
    if (!this.file || this.busy) return;
    this.busy = true;
    this.error = '';
    try {
      const item = await this.api.upload(this.file);
      if (this.closed) return;
      this.page = 1;
      this.file = undefined;
      this.open(item);
    } catch (e) {
      this.error = message(e);
    } finally {
      this.busy = false;
    }
  }
  originalError = '';
  async loadOriginal() {
    if (!this.item || this.preview) return;
    const signal = this.controller.signal;
    this.originalError = '';
    try {
      const blob = await this.api.download(this.item, signal, 'original');
      if (!signal.aborted) this.preview = URL.createObjectURL(blob);
    } catch (e) {
      if (!signal.aborted) this.originalError = message(e);
    }
  }
  result = '';
  snapshots: { url: string; time: number }[] = [];
  async snapshot(video: HTMLVideoElement) {
    const signal = this.controller.signal;
    video.pause();
    const time = video.currentTime;
    this.error = '';
    try {
      const blob = await captureFrame(video);
      if (!signal.aborted) this.snapshots.push({ url: URL.createObjectURL(blob), time });
    } catch {
      if (!signal.aborted) this.error = 'Hãy phát video trước khi chụp khung hình.';
    }
  }
  filename = '';
  async loadResult() {
    const signal = this.controller.signal;
    if (!this.item) return;
    this.error = '';
    try {
      const blob = await this.api.download(this.item, signal);
      if (signal.aborted) return;
      this.result = URL.createObjectURL(blob);
      this.filename =
        'traffic-lens-' +
        this.item.id +
        '.' +
        (blob.type === 'image/jpeg' ? 'jpg' : blob.type.split('/')[1]);
    } catch (e) {
      if (!signal.aborted) this.error = message(e);
    }
  }
  labels = labels;
  waiting = waiting;
  private timer?: number;
  private controller = new AbortController();
  open(item: Detection) {
    this.item = item;
    if (item.status === 'COMPLETED') {
      void this.loadOriginal();
      void this.loadResult();
    }
    if (waiting(item.status))
      this.timer = window.setTimeout(() => this.refresh(), 5000);
  }
  async refresh() {
    const signal = this.controller.signal;
    if (!this.item || signal.aborted) return;
    this.error = '';
    try {
      const item = await this.api.detail(this.item.id, signal);
      if (!signal.aborted) this.open(item);
    } catch (e) {
      if (!signal.aborted) this.error = message(e);
    }
  }
  reset() {
    this.cameraVisible = false;
    for (const shot of this.snapshots) URL.revokeObjectURL(shot.url);
    this.snapshots = [];
    this.originalError = '';
    this.historyVisible = false;
    this.busy = false;
    if (this.result) URL.revokeObjectURL(this.result);
    this.result = '';
    window.clearTimeout(this.timer);
    this.controller.abort();
    this.controller = new AbortController();
    this.clearPreview();
    this.item = undefined;
    this.error = '';
  }
  ngOnDestroy() {
    this.closed = true;
    this.reset();
  }
}
