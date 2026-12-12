# Meta Ads Node.js ETL & GitHub Actions (Giai đoạn 1)

Bộ ETL Node.js không phụ thuộc thư viện ngoài (`node >= 20`) thay thế cho phần kéo dữ liệu nặng trên Google Apps Script:
- **Không bị giới hạn 6 phút/lần hay 90 phút trigger/ngày** của Google Apps Script.
- **Chạy song song đa tài khoản** (`CONCURRENCY=3`) và tự động chia đôi khoảng ngày nếu Meta API quá tải.
- **Lọc sẵn `impressions > 0`** và **Smart Upsert** (chỉ ghi phần thay đổi, không xóa/ghi đè vô ích, không bị lỗi dấu phẩy/chấm theo locale Google Sheets).

---

## 1. Cấu hình 1 lần duy nhất (mất ~5 phút)

### Bước 1: Tạo Google Service Account & cấp quyền ghi 3 Sheets
1. Truy cập [Google Cloud Console](https://console.cloud.google.com/) → chọn hoặc tạo 1 project → bật **Google Sheets API**.
2. Vào **IAM & Admin → Service Accounts → Create Service Account** (đặt tên vd `meta-ads-etl`).
3. Vào tab **Keys → Add Key → Create new key → JSON** để tải file `.json` về máy.
4. Mở cả **3 file Google Sheets** (`Meta Ads - Campaign Data`, `Meta Ads - AdSet Data`, `Meta Ads - Ad & Creative Data`) → bấm **Share (Chia sẻ)** cho email của Service Account (dạng `...@...iam.gserviceaccount.com`) với quyền **Editor (Người chỉnh sửa)**.

### Bước 2: Thêm 2 Secrets vào GitHub Repository
Vào repo GitHub của bạn → **Settings → Secrets and variables → Actions → New repository secret**:
1. `META_ACCESS_TOKEN`: Dán System User Access Token của Meta Ads.
2. `GOOGLE_SERVICE_ACCOUNT_JSON`: Mở file `.json` vừa tải ở Bước 1 bằng Notepad, copy toàn bộ nội dung dán vào đây.

---

## 2. Cách sử dụng

### Tự động hàng đêm
Workflow [`.github/workflows/meta-ads-etl.yml`](../.github/workflows/meta-ads-etl.yml) tự chạy mỗi ngày lúc **01:00 sáng (GMT+7)** để đồng bộ cửa sổ 7 ngày gần nhất cho cả 3 tầng (`campaign`, `adset`, `ad`).

*(Lưu ý: Khi đã bật GitHub Actions chạy đêm, bạn có thể tắt bớt trigger `importDataFromJSON`, `importAdSetData`, `importAdData` trong Apps Script để tránh chạy trùng).*

### Chạy bù lịch sử (Backfill 90 ngày / Full năm 2026) bằng 1 click
1. Vào tab **Actions** trên GitHub → chọn workflow **Meta Ads ETL Sync** → bấm **Run workflow**.
2. Chọn:
   - `mode`: `backfill`
   - `days`: `90` (hoặc để trống `days` và điền `since: 2026-01-01` để kéo cả năm 2026)
   - `tiers`: `campaign,adset,ad`
3. Bấm **Run workflow** — toàn bộ 7 tài khoản sẽ chạy xong trong vài phút.

### Chạy trực tiếp trên máy tính (Local)
```powershell
$env:META_ACCESS_TOKEN = "EAA..."
$env:GOOGLE_SERVICE_ACCOUNT_JSON = "C:\path\to\service-account.json"

# Sync 7 ngày gần nhất
npm.cmd run etl:daily

# Backfill 90 ngày
npm.cmd run etl:backfill90

# Backfill từ 01/01/2026
node etl/sync.js --mode backfill --since 2026-01-01 --tiers campaign,adset,ad
```
