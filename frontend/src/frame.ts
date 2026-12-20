export function captureFrame(video: HTMLVideoElement, maxWidth = video.videoWidth) {
  if (!video.videoWidth || !video.videoHeight || video.readyState < 2)
    throw new Error('Chưa có khung hình');
  const canvas = document.createElement('canvas');
  canvas.width = Math.min(video.videoWidth, maxWidth);
  canvas.height = Math.max(1, Math.round(video.videoHeight * canvas.width / video.videoWidth));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Không thể tạo ảnh');
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Không thể lưu ảnh')), 'image/jpeg', 0.92),
  );
}
