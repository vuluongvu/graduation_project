import { Component } from '@angular/core';
import { Api, ApiError, message } from './api';
@Component({
  selector: 'app-root',
  standalone: true,
  templateUrl: './app.html',
})
export class App {
  api = new Api();
  register = false;
  busy = false;
  error = '';
  username = '';
  toggle() {
    this.register = !this.register;
    this.error = '';
  }
  logout() {
    this.api.token = '';
    this.username = '';
    this.register = false;
    this.error = '';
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
  async authenticate(method: 'login' | 'register', body: object) {
    if (this.busy) return;
    this.busy = true;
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
