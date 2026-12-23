import { Component, NgZone, inject } from '@angular/core';
import { Workspace } from './workspace';
import { Api, ApiError, message } from './api';
@Component({
  selector: 'app-root',
  standalone: true,
  imports: [Workspace],
  templateUrl: './app.html',
})
export class App {
  api = new Api();
  private zone = inject(NgZone);
  googleId = document.querySelector<HTMLMetaElement>(
    'meta[name="google-client-id"]',
  )?.content;
  googleClient?: { requestCode(): void };
  constructor() {
    void this.restore();
    if (!this.googleId) return;
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.onload = () => {
      this.googleClient = google.accounts.oauth2.initCodeClient({
        client_id: this.googleId!,
        scope: 'openid email profile',
        ux_mode: 'popup',
        callback: ({ code }) =>
          this.zone.run(() => {
            if (code) void this.authenticate('google', { code });
            else this.error = 'Google chưa cấp quyền đăng nhập.';
          }),
        error_callback: () =>
          this.zone.run(() => {
            this.error = 'Cửa sổ Google đã đóng hoặc bị chặn.';
          }),
      });
    };
    script.onerror = () => {
      this.error = 'Không tải được đăng nhập Google.';
    };
    document.head.append(script);
  }
  register = false;
  busy = false;
  error = '';
  username = '';
  toggle() {
    this.register = !this.register;
    this.error = '';
  }
  async restore() {
    this.busy = true;
    try {
      this.username = await this.api.restore();
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 401)) this.error = message(e);
    } finally {
      this.busy = false;
    }
  }
  async logout() {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.api.logout();
      this.username = '';
      this.register = false;
      this.error = '';
    } catch {
      this.error = 'Chưa đăng xuất được. Vui lòng thử lại.';
    } finally {
      this.busy = false;
    }
  }
  submit(form: HTMLFormElement) {
    const fields = new FormData(form);
    const username = String(fields.get('username')).trim();
    const password = String(fields.get('password'));
    if (!username || (this.register && username.length < 8)) {
      this.error = 'Kiểm tra lại tên đăng nhập.';
      return;
    }
    if (this.register && password !== fields.get('confirm')) {
      this.error = 'Mật khẩu nhập lại chưa khớp.';
      return;
    }
    const body = this.register
      ? { username, password, email: fields.get('email') }
      : { username, password };
    void this.authenticate(this.register ? 'register' : 'login', body);
  }
  async authenticate(method: 'login' | 'register' | 'google', body: object) {
    if (this.busy) return;
    this.busy = true;
    this.username = '';
    this.error = '';
    try {
      this.username = await this.api.signIn(method, body);
    } catch (e) {
      this.error =
        method === 'login' &&
        e instanceof ApiError &&
        [401, 404].includes(e.status)
          ? 'Sai tên đăng nhập hoặc mật khẩu.'
          : message(e);
    } finally {
      this.busy = false;
    }
  }
}
declare const google: {
  accounts: {
    oauth2: {
      initCodeClient(config: {
        client_id: string;
        scope: string;
        ux_mode: 'popup';
        callback: (response: { code?: string }) => void;
        error_callback: () => void;
      }): { requestCode(): void };
    };
  };
};
