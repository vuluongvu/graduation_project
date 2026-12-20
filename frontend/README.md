# Traffic Lens

Angular standalone, SCSS, Node 24. Trong frontend chạy `npm install`, `npm start`, mở http://localhost:4200. Proxy phát triển chuyển /api sang http://localhost:3000. Khi deploy cần reverse proxy cùng origin. Chạy `npm test` cho test API giả lập với Node 24 và `npm run build` để biên dịch Angular.

Nếu NestJS chạy trong Docker ở cổng 3001, dùng `npm run start:docker` thay cho `npm start`.

## Đã có ở NestJS

- POST /api/v1/auth/login, POST /api/v1/auth/register trả data.accessToken. GET /api/v1/auth/me trả data.username. JWT nằm trong bộ nhớ, tải lại trang sẽ cần đăng nhập.
- POST /api/v1/detections nhận multipart file JPG, PNG, MP4. Máy chủ quyết định giới hạn kích thước. Worker xử lý cả ảnh và MP4.
- GET /api/v1/detections/:id trả trạng thái và thông số xử lý cho chủ sở hữu. Angular kiểm tra mỗi 5 giây.
- GET /api/v1/detections/:id/download trả JPEG hoặc MP4 H.264 sau khi hoàn thành. Angular dùng cùng một Blob để xem và tải.
- GET /api/v1/detections/:id/original trả tệp gốc để so sánh khi mở lại từ lịch sử.
- GET /api/v1/detections?page=1&limit=10 trả items và total của tài khoản hiện tại, mới nhất trước.
- DELETE /api/v1/detections/:id trả 204 khi xóa xong. Tác vụ đang chờ hoặc đang xử lý trả 409. Sai chủ sở hữu trả 404.
- POST /api/v1/camera/frame nhận JPEG dưới 2 MiB và trả JPEG đã đánh dấu. Chỉ bật camera trên localhost hoặc HTTPS. Angular đợi 4 giây sau mỗi kết quả trước khi gửi ảnh tiếp theo. Khi ẩn trang hoặc chuyển chức năng, camera dừng. Không tạo lịch sử.

Khi xem video kết quả, chọn **Chụp khung hình** để lấy ảnh JPEG tại thời điểm hiện tại. Chọn ảnh nhỏ để tua lại. Tải ảnh cần giữ trước khi rời trang kết quả vì các ảnh chỉ tồn tại trong phiên xem.

## Hợp đồng dự kiến, chưa có trên backend

Các đường dẫn bên dưới dùng tiền tố /api/v1. Backend phải lấy chủ sở hữu từ JWT cho mọi thao tác với detection.

- POST /auth/google nhận {code} từ Google Identity Services popup, kiểm tra origin và X-Requested-With, đổi mã phía server và trả data.accessToken. Đăng ký origin ứng dụng, điền Web Client ID công khai trong meta google-client-id của src/index.html sau khi có endpoint. Không đặt client secret trong frontend.

## Kiểm tra thủ công

Thử 390px và 1280px. Đăng ký, đăng xuất, đăng nhập lại, chọn tệp sai định dạng rồi ảnh và video hợp lệ. Kiểm tra trạng thái, so sánh, chụp khung hình, tải tệp, mở lại từ lịch sử, phân trang và xác nhận xóa. Dùng hai tài khoản để kiểm tra quyền truy cập. Thử cả trường hợp từ chối quyền camera và tắt camera khi chuyển tab.
