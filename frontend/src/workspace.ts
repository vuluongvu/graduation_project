import { Component, Input, OnDestroy } from '@angular/core';
import { Api, Detection, validFile, message, labels, waiting } from './api';
@Component({
  selector: 'app-workspace',
  standalone: true,
  templateUrl: './workspace.html',
})
export class Workspace implements OnDestroy {
  @Input({ required: true }) api!: Api;
  file?: File;
  preview = '';
  busy = false;
  error = '';
  item?: Detection;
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
      this.clearPreview();
      this.open(item);
    } catch (e) {
      this.error = message(e);
    } finally {
      this.busy = false;
    }
  }
  labels = labels;
  waiting = waiting;
  private timer?: number;
  private controller = new AbortController();
  open(item: Detection) {
    this.item = item;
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
