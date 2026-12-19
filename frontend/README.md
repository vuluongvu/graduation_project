# Traffic Lens

Angular standalone, SCSS, Node 24. Trong frontend chạy `npm install`, `npm start`, mở http://localhost:4200. Proxy phát triển chuyển /api sang http://localhost:3000. Khi deploy cần reverse proxy cùng origin. Chạy `npm test` cho test API giả lập với Node 24 và `npm run build` để biên dịch Angular.

## Đã có ở NestJS trên be/feat/detection-worker

- POST /api/v1/auth/login, POST /api/v1/auth/register trả data.accessToken. GET /api/v1/auth/me trả data.username. JWT nằm trong bộ nhớ, tải lại trang sẽ cần đăng nhập.
- POST /api/v1/detections nhận multipart file JPG, PNG, MP4. Máy chủ quyết định giới hạn kích thước. Worker hiện chỉ xử lý ảnh.

## Hợp đồng dự kiến, chưa có trên backend

Các đường dẫn bên dưới dùng tiền tố /api/v1. Backend phải lấy chủ sở hữu từ JWT cho mọi thao tác với detection.

- POST /auth/google nhận {code} từ Google Identity Services popup, kiểm tra origin và X-Requested-With, đổi mã phía server và trả data.accessToken. Đăng ký origin ứng dụng, điền Web Client ID công khai trong meta google-client-id của src/index.html sau khi có endpoint. Không đặt client secret trong frontend.
- GET /detections/:id trả data gồm id, originalName, fileSize, mediaType (IMAGE hoặc VIDEO), status (PENDING, PROCESSING, COMPLETED, FAILED), createdAt ISO. Poll 5 giây, dừng khi lỗi hoặc rời màn hình.
- GET /detections/:id/download trả nhị phân JPEG, PNG hoặc MP4 trực tiếp khi COMPLETED. Không bọc trong JSON.
- GET /detections?page=1&limit=10 trả data gồm items là mảng detection mới nhất trước và total là tổng số bản ghi.
- DELETE /detections/:id trả 204 hoặc 2xx. Máy chủ cần từ chối xóa khi còn chờ hoặc đang xử lý.

## Kiểm tra thủ công

Thử 390px và 1280px. Đăng ký, đăng xuất, đăng nhập lại, chọn tệp sai định dạng rồi ảnh hợp lệ. Kiểm tra preview và upload. Khi backend sẵn sàng, kiểm tra Google, trạng thái lỗi và hoàn thành, tải ảnh, mở lại từ lịch sử, phân trang và xác nhận xóa. Dùng hai tài khoản để kiểm tra quyền truy cập.
