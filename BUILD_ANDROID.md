# Build APK Android trên Windows

Chuẩn bị Node.js, Android SDK, JDK và file `.env` trong `uninest-app`. Đặt `EXPO_PUBLIC_API_URL` và `EXPO_PUBLIC_WS_URL` theo IP hoặc tên miền backend mà điện thoại sẽ dùng.

```powershell
cd D:\Projects\UniNest\uninest-app
npm ci
npm run build:apk
```

APK được tạo tại `android/app/build/outputs/apk/release/app-release.apk`, gồm arm64 và x86_64. Script tự chạy Expo prebuild, build release và tháo ổ U tạm sau khi xong. Nếu ổ U đang được sử dụng, cần giải phóng ổ đó trước khi build. Khi đổi API URL trong `.env`, phải build và cài lại APK.

APK thử nghiệm cho phép HTTP nội bộ để kết nối backend qua IP máy tính. Điện thoại và máy tính phải cùng mạng, backend phải lắng nghe trên cổng 3001; nếu IP máy tính đổi, cập nhật `.env` và build lại APK. Với bản phát hành công khai, dùng URL HTTPS và bỏ cấu hình HTTP nội bộ.

Bản APK này ký bằng debug keystore để thử nghiệm; không dùng để phát hành trên cửa hàng ứng dụng. Nếu Android không cho cài đè do chữ ký khác, gỡ bản cũ rồi cài bản mới; thao tác gỡ app sẽ xóa bản nháp lưu trên thiết bị.
