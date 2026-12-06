# PAWCARE Pawmate

Pawmate 把 PAWCARE 官方 LINE 的住宿預約、照護日報與住宿文件接到後台。後台分為「今日工作台」「預約與房務」「照護與交班」。側欄「PAWCARE 示範資料」可切回原本的瀏覽器示範與既有本機資料。

## 本機啟動與測試

使用 Node.js 24（含內建 SQLite），無須安裝 npm 套件。

~~~powershell
node scripts/dev.mjs
node --test --test-isolation=none
node scripts/build-pages.mjs
~~~

開啟 [本機預覽](http://127.0.0.1:4173/)。預覽只綁定 localhost，資料寫入 .local/pawmate-v1.sqlite。它使用與部署版相同的 Worker 路由和 SQL migration，在本機以 SQLite 和資料庫內的檔案儲存模擬 D1 與 R2。LINE 推送和 Sheets 同步也是模擬。本機帳號如下。

| 角色 | 員工 ID | 本機測試密碼 |
|---|---|---|
| 老闆 | owner | pawcare-owner-2026 |
| 店長 | manager | pawcare-manager-2026 |
| 照護員工 | amy | pawcare-amy-2026 |
| 照護員工 | bo | pawcare-bo-2026 |

1. 以店長登入，在「預約與房務」送出模擬 LINE 預約。可先只送「我要預約」，再補上毛孩、種類、飼主和兩個日期。
2. 確認預約後手動同步當月班表。房務頁會顯示主責人及分派理由。「照護與交班」可改派或鎖定個別工作。
3. 照護員工登入後開啟自己的工作，填寫照護事實和上傳照片。完成後可留下內部交班備註，也可預覽日報、選擇當天要發送的照片，再提交草稿。同一筆住宿的照護人員可看到交班備註。
4. 店長核准後按「模擬發送 LINE」。預約確認單可在確認後建立。退房照護摘要須到退房日期且所有工作已完成。若要在預覽中走完跨日流程，可先完成工作，再以退房日重啟，例如 $env:PAWMATE_MOCK_TODAY='2026-12-08'，使用與本機住宿相符的日期。自動測試會獨立模擬時間推進，不改動預覽資料。

可選擇以 $env:PAWMATE_MOCK_FAIL_ONCE='1' 啟動，讓每次核准的第一次推送模擬「LINE 已接收但回應遺失」。重試保留同一個 LINE retry key。設定 $env:PAWMATE_TEST_ARTIFACTS='1' 再跑測試，會在 .local/test-artifacts 產生驗收用 PDF。

## 排班範例與分派

Google Sheets 預設工作表名稱為「排班」，工作表時區設為 Asia/Taipei。以下資料可貼入 Google Sheets。API 範例見 [schedule.json](examples/schedule.json)。

~~~text
員工 ID	日期	班次開始	班次結束	照護資格
amy	2026-12-06	08:00	20:00	basic,medication
bo	2026-12-06	08:00	20:00	basic
amy	2026-12-07	08:00	20:00	basic,medication
bo	2026-12-07	08:00	20:00	basic
~~~

匯入以月份為單位，較新的來源版本會取代該月班次，包括來源回傳空月。較舊或重複版本會保留現有班表。格式或員工 ID 錯誤會保留上次成功的班表並顯示錯誤。跨午夜班次請以 24:00 為界拆成兩列。範例排班預設使用 basic 資格。本機手動同步會把範例人員的班次套用到所選月份的每天。

住宿房晚包括入住日，退房日釋出房晚供下一筆入住。新住宿每天預設有 09:00 與 18:00 照護，從入住日排到退房日前一天。老闆可設定新住宿的照護時間與所需資格。分派時先依班次覆蓋與資格選出主責，再依該日工作量分配執行人。同等工作量時優先由主責執行。同步只重排合格人選有變動且未完成、未鎖定的工作。鎖定人員失去合格班次時會提示衝突，解除鎖定後重新評估該筆分派。找不到人選時顯示待處理。

第一版以一隻毛孩為一筆住宿，接受貓和狗，預約最長 31 晚。日報以一天一份、同住宿最多 4 張照片為限。R2 照片接受 1 MB 以內的 JPEG 或 PNG。員工可以對已有自己照護紀錄的住宿日期提交日報。店長核准時固定草稿版本、照片、LINE 對象與重試鍵。首次嘗試發送時建立有效 7 天的照片與 PDF 簽章連結，重試沿用相同連結，持有連結的人可在期限內開啟。

## 正式服務設定

正式部署或連線前請先取得確認。部署所需設定如下。

- **Cloudflare**　建立 D1 和未開放公開存取的 R2。將資源資料填入 [Worker 設定](worker/wrangler.toml)，套用 [D1 migrations](worker/migrations/)，並把預設房間代號換成旅館房間。執行 Pages build 後使用 dist 與 [Pages 設定](wrangler.pages.toml)，設定 PAWMATE_API service binding 指向 Worker。將 PUBLIC_BASE_URL 設為該 Pages 的正式 HTTPS 網址。可在首次部署時用 scripts/bootstrap-owner.mjs 接收標準輸入的強密碼並產生一次性初始化 SQL，經 D1 套用後用老闆帳號建立正式員工。正式資料庫不含本機測試帳號。
- **LINE**　同一 PAWCARE 官方帳號的 Messaging API Channel Secret 與 Access Token 分別放在 Workers Secrets 的 LINE_CHANNEL_SECRET 與 LINE_ACCESS_TOKEN。Webhook 使用 Pages 的 /api/line/webhook，開啟 webhook 與重送。MEDIA_SIGNING_SECRET 使用另一組獨立隨機密鑰。推送狀態代表 LINE 平台接受請求。首次嘗試推送後 23 小時停止重試同一筆發送，店長可查對平台狀態。[LINE 重試行為](https://developers.line.biz/en/docs/messaging-api/retrying-api-request/)
- **Google Apps Script**　把 [Code.gs](examples/Code.gs) 貼入旅館的 Apps Script 專案。在 Script Properties 設定 SPREADSHEET_ID、SHEET_NAME、SHEETS_SECRET 與 PAWMATE_IMPORT_URL。匯入 URL 指向 Pages 的 /api/sheets/import。SHEETS_SECRET 與 Worker 的 Secret 相符。以可由 Worker 呼叫的 HTTPS 網頁應用程式部署，使用具有讀取試算表權限的身分執行。在後台以老闆帳號填入 /exec 網址，供店長手動同步。執行 installDailyTrigger 安裝每日觸發，將本月及次月班表推送到 Worker。
- **AI**　需要自然語句解讀時，設定 Worker 的 AI binding 和支援聊天 JSON 輸出的 AI_MODEL。啟用後，LINE 預約文字會交由該模型擷取欄位。日報與摘要只把欄位名稱交給模型排序，照護內容逐筆讀取已保存紀錄。沒有模型時使用範例欄位格式和固定稿件組合。房況、分派及權限由程式與資料庫處理。
- **Secrets**　[變數範本](worker/.dev.vars.example) 列出名稱。正式值由 Cloudflare Workers Secrets 和 Apps Script 的 Script Properties 管理。

## 驗收範圍

自動測試用兩個住宿夜晚驗證 LINE 補件與事件重送、店長確認、手動同步與 Apps Script 匯入、主責與執行人分配、照片上傳、照護紀錄、日報與兩份 PDF 核准後發送。另驗證角色越權、同房並行確認、相鄰房晚、班表錯誤顯示與鎖定保留、過期或竄改的連結、草稿更新後舊版本核准遭拒，以及推送回應遺失後的去重。真實 Cloudflare、LINE、Apps Script、Google Sheets 和 Workers AI 帳號等待設定與連線驗收。
