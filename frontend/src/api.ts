export class ApiError extends Error {
  constructor(publicStatus: number, message: string) {
    super(message);
    this.status = publicStatus;
  }
  readonly status: number;
}
export interface Detection {
  id: number;
  originalName: string;
  fileSize: number;
  mediaType: 'IMAGE' | 'VIDEO';
  status: 'PENDING' | 'PROCESSING' | 'FAILED' | 'COMPLETED';
  createdAt?: string;
  errorMessage?: string | null;
  processingTimeMs?: number | null;
  totalFrames?: number | null;
  processingFps?: number | null;
  inferenceTimeMs?: number | null;
  stats?: {
    model: string;
    count: number;
    confidence: number | null;
    validation?: {
      precision: number;
      recall: number;
      mAP50: number;
      'mAP50-95': number;
    };
  } | null;
}
export function validFile(file: File) {
  const extension = file.name.split('.').pop()?.toLowerCase();
  const types: Record<string, string> = {
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    mp4: 'video/mp4',
  };
  return (
    file.size > 0 &&
    file.name.includes('.') &&
    !!extension &&
    types[extension] === file.type
  );
}
export const labels = {
  PENDING: 'Đang chờ',
  PROCESSING: 'Đang xử lý',
  COMPLETED: 'Hoàn thành',
  FAILED: 'Thất bại',
};
export function waiting(status: Detection['status']) {
  return status === 'PENDING' || status === 'PROCESSING';
}
export class Api {
  history(page: number, signal: AbortSignal) {
    return this.request<{ items: Detection[]; total: number }>(
      'detections?page=' + page + '&limit=10',
      { signal },
    );
  }
  remove(id: number, signal: AbortSignal) {
    return this.response('detections/' + id, { method: 'DELETE', signal });
  }
  detail(id: number, signal: AbortSignal) {
    return this.request<Detection>('detections/' + id, { signal });
  }
  upload(file: File) {
    const body = new FormData();
    body.set('file', file);
    return this.request<Detection>('detections', { method: 'POST', body });
  }
  token = '';
  private userId?: number;
  private refreshing?: Promise<void>;

  private clearSession() {
    this.token = '';
    this.userId = undefined;
  }

  private async renew() {
    const before = this.token;
    const data = await this.request<{ accessToken: string; userId: number }>(
      'auth/refresh',
      {
        method: 'POST',
        headers: { 'X-Requested-With': 'XMLHttpRequest' },
      },
    );
    if (
      before !== this.token ||
      !data?.accessToken ||
      (this.userId !== undefined && this.userId !== data.userId)
    ) {
      throw new ApiError(401, 'Phiên đăng nhập đã thay đổi.');
    }
    this.token = data.accessToken;
    this.userId = data.userId;
  }

  async restore() {
    await this.renew();
    return this.profile();
  }

  async logout() {
    await this.refreshing?.catch(() => {});
    await this.response('auth/logout', {
      method: 'POST',
      headers: { 'X-Requested-With': 'XMLHttpRequest' },
    });
    this.clearSession();
  }

  async response(
    path: string,
    options: RequestInit = {},
    retry = true,
  ): Promise<Response> {
    const headers = new Headers(options.headers);
    const publicAuth = [
      'auth/login',
      'auth/register',
      'auth/google',
      'auth/refresh',
      'auth/logout',
    ].includes(path);
    const sentToken = publicAuth ? '' : this.token;
    const owner = this.userId;
    if (sentToken) headers.set('Authorization', 'Bearer ' + sentToken);
    const response = await fetch('/api/v1/' + path, { ...options, headers });
    if (!response.ok) {
      if (response.status === 401 && sentToken) {
        if (retry && this.token === sentToken) {
          this.refreshing ??= this.renew().finally(() => {
            this.refreshing = undefined;
          });
          try {
            await this.refreshing;
          } catch (error) {
            if (
              error instanceof ApiError &&
              error.status === 401 &&
              this.token === sentToken
            ) {
              this.clearSession();
            }
            throw error;
          }
          return this.response(path, options, false);
        }
        // A different request may already have finished refreshing this account.
        if (
          retry &&
          this.token &&
          owner !== undefined &&
          owner === this.userId
        ) {
          return this.response(path, options, false);
        }
        if (this.token === sentToken) this.clearSession();
      }
      const messages: Record<number, string> = {
        400: 'Dữ liệu không hợp lệ.',
        401: 'Phiên đã hết hạn. Hãy đăng nhập lại.',
        403: 'Bạn không có quyền truy cập.',
        404: 'Không tìm thấy dữ liệu hoặc API chưa sẵn sàng.',
        409: path.startsWith('detections/')
          ? 'Tác vụ chưa hoàn tất. Hãy kiểm tra lại trạng thái.'
          : 'Tên đăng nhập hoặc email đã được sử dụng.',
        413: 'Tệp quá lớn.',
        429: 'Có quá nhiều yêu cầu. Vui lòng thử lại sau.',
      };
      throw new ApiError(
        response.status,
        messages[response.status] ?? 'Máy chủ chưa xử lý được yêu cầu.',
      );
    }
    return response;
  }
  async download(
    item: Detection,
    signal: AbortSignal,
    source: 'original' | 'download' = 'download',
  ) {
    const response = await this.response(
      'detections/' + item.id + '/' + source,
      { signal },
    );
    const blob = await response.blob();
    const types =
      item.mediaType === 'IMAGE' ? ['image/jpeg', 'image/png'] : ['video/mp4'];
    if (!blob.size || !types.includes(blob.type))
      throw new ApiError(502, 'Định dạng kết quả không hợp lệ.');
    return blob;
  }
  async request<T>(path: string, options: RequestInit = {}): Promise<T> {
    const response = await this.response(path, options);
    const result = await response.json();
    return result.data;
  }
  async signIn(method: 'login' | 'register' | 'google', body: object) {
    const data = await this.request<{ accessToken: string; userId: number }>(
      'auth/' + method,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: JSON.stringify(body),
      },
    );
    if (!data?.accessToken) throw new Error('Thiếu mã đăng nhập');
    this.token = data.accessToken;
    this.userId = data.userId;
    return this.profile();
  }

  private async profile() {
    try {
      return (await this.request<{ username: string }>('auth/me')).username;
    } catch (error) {
      this.clearSession();
      throw error;
    }
  }
}
export function message(error: unknown) {
  return error instanceof ApiError
    ? error.message
    : 'Không kết nối được máy chủ. Vui lòng thử lại.';
}
