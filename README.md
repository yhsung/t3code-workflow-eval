# T3 Code 通用 workflows

從 [win4r/t3code-workflows-godot](https://github.com/win4r/t3code-workflows-godot) 改編的兩個 **通用** T3 Code（Labs / Nightly）workflow。Godot 專屬的指令、匯出預設與檔案型態都拿掉了，改成任何 git 專案都能設定的參數。

- `review-loop`：Codex 在自己的 worktree 開分支 → 跑你指定的測試 → Claude 與 Antigravity 並行唯讀審查 → 最多 3 輪 → 問你要不要本地 merge。
- `bundle-watch`：平日 07:00 clone 已 commit 的分支 → 跑可選的 build → 量測輸出路徑 → 成長超標才問你。

兩支 workflow 名稱維持 `review-loop` / `bundle-watch`，是原 Godot 版的 **drop-in 替換**；不要同時安裝兩套，否則名稱衝突。

## 安裝

```bash
# 從 GitHub 安裝
git clone https://github.com/yhsung/t3code-workflow-eval.git
cp t3code-workflow-eval/workflows/*.js ~/.t3/workflows/

# 或在已 clone 的 repo 目錄內執行
cp workflows/review-loop.js workflows/bundle-watch.js ~/.t3/workflows/
```

server 會自動監看 `~/.t3/workflows/`（或 `T3CODE_WORKFLOWS`），改完不用重啟。server log 出現 `Workflows registered` 即代表載入成功；也可在 command palette 用 **Open workflows → Definitions** 確認。

前置條件：

- T3 Code Nightly，且 Labs → Workflows 已開啟
- Providers 啟用 Codex、Claude（`claudeAgent`）與 Antigravity（Antigravity 預設關閉）
- 專案是 git repo，且已用 `t3 project add <路徑>` 註冊
- provider CLI 在 **server** 的 `PATH` 上

## 需要改的常數（檔案最上方 `EDIT THESE`）

### review-loop.js

| 常數 | 說明 |
| --- | --- |
| `PROJECT` | 專案絕對路徑；也可由 `--input.project` 覆蓋 |
| `BASE_REF` | 分支起點與 merge 目標，預設 `main`；可由 `baseRef` 覆蓋 |
| `TEST_COMMAND` |  builder 必須執行的測試指令；`""` 代表不跑測試。例如 `npm test`、`cmake --build build && ctest --test-dir build`、`go test ./...`；可由 `testCommand` 覆蓋 |
| `BUILDER` / `REVIEWERS` | instance id 與 model slug，請照 **Settings → Providers** 顯示的抄 |
| `MAX_ROUNDS` | 最多修正輪數，預設 3 |

### bundle-watch.js

| 常數 | 說明 |
| --- | --- |
| `PROJECT` / `PROJECT_LABEL` / `BRANCH` | 專案路徑、顯示名稱、量測的分支 |
| `BUILD_COMMAND` | 在 clone 內執行的 build；`""` 代表不 build。例如 `npm run build`、`cmake -S . -B build && cmake --build build`、`make -j4` |
| `OUTPUT_PATH` | 相對於 clone 的量測目標：目錄（`dist`、`build/Release`）或單檔（通常 `.zip` / `.pck`）；`.` 表示整個 repo |
| `CODE_PATTERNS` | 算進 `codeKb` 的副檔名 regex，預設定義常見原始碼與 Godot 場景/著色器 |
| `WHEN` / `CODE_GROWTH` / `TOTAL_GROWTH` | 平日執行時間、源碼 +10%、輸出 +15% 警報 |
| `STORE_KEY` / `INVESTIGATOR` | 基線儲存 key；調查 agent 的模型（`undefined` 用專案預設） |

所有常數都能在啟動時用 `--input` 覆蓋：`project`、`baseRef` / `branch`、`testCommand`、`buildCommand`、`outputPath`、`codePatterns`、`projectLabel`。

## Workflow 流程圖

### `review-loop`

```mermaid
flowchart TD
    A[開始 review-loop] --> B[合併檔案常數與 --input 設定]
    B --> C[在專案 worktree 建立新分支]
    C --> D[Builder 實作並 commit]
    D --> E{TEST_COMMAND 是否設定}
    E -->|是| F[執行指定測試]
    E -->|否| G[testsPassed 設為 true]
    F --> H[進入審查輪次]
    G --> H

    H --> I{輪次是否在 1 到 3 之內}
    I -->|是| K[Claude 與 Antigravity 並行唯讀審查]
    I -->|否| J[停止：未核准]
    K --> L{所有 Reviewer 都核准且測試通過}

    L -->|否| M[彙整問題，送回 Builder 同一個 thread]
    M --> N[修正並 commit]
    N --> H

    L -->|是| O[詢問 approve-merge]
    O -->|Leave on branch| P[保留分支，結束]
    O -->|Merge| Q[檢查 main 工作目錄是否乾淨且位於 baseRef]
    Q -->|條件不符或發生衝突| R[不合併、衝突則 merge --abort]
    Q -->|條件符合| S[git merge --no-ff 不 push]
    S --> T[回報 merge commit 或失敗原因]
```

### `bundle-watch`

```mermaid
flowchart TD
    A[平日 07:00 或手動 --input 啟動] --> B[合併專案、分支、build、output、label 設定]
    B --> C[clone 指定分支到暫存目錄]
    C --> D{BUILD_COMMAND 是否設定}
    D -->|是| E[在 fresh clone 執行 build]
    D -->|否| F[直接量測 committed checkout]
    E --> G[量測 OUTPUT_PATH]
    F --> G

    G --> H{目標是 zip 或目錄}
    H -->|zip| I[解析檔案大小與 codeKb]
    H -->|目錄或檔案| J[遞迴或 stat 計算 packKb]
    I --> K[讀取持久化 baseline]
    J --> K

    K -->|不存在| L[寫入第一次 baseline]
    L --> M[結束本次量測]
    K -->|存在| N{code 增長大於 10% 或 pack 增長大於 15%}

    N -->|否| O{pack 縮小且 code 未增長}
    O -->|是| P[降低 baseline]
    O -->|否| Q[保留 baseline]
    P --> M
    Q --> M

    N -->|是| R[詢問 growth 選項]
    R -->|Ignore today| S[忽略本次]
    R -->|Accept as new baseline| T[接受並寫入新 baseline]
    R -->|Find what grew| U[啟動唯讀 Investigator agent]
    U --> V[回報可能原因與修正建議，不改檔案]
    S --> M
    T --> M
    V --> M
```

## 使用範例

```bash
# Node.js：review + 測試
t3 workflow start review-loop \
  --input '{"task":"重構 log parser","testCommand":"npm test"}' \
  --key refactor-1

# C++/CMake：review + 測試
t3 workflow start review-loop \
  --input '{"task":"加入 CRC 檢查","testCommand":"cmake --build build && ctest --test-dir build"}' \
  --key crc-1

# 前端：量測 dist/
t3 workflow start bundle-watch \
  --input '{"scheduledAt":"2026-12-07T12:00:00.000Z","project":"/repos/web","buildCommand":"npm run build","outputPath":"dist","projectLabel":"web"}' \
  --key manual-1

# Godot（沿用舊行為）
t3 workflow start bundle-watch \
  --input '{"scheduledAt":"2026-12-07T12:00:00.000Z","project":"/repos/game","buildCommand":"/Applications/Godot.app/Contents/MacOS/Godot --headless --path . --export-pack SizeProbe export.zip","outputPath":"export.zip"}' \
  --key manual-godot-1
```

每次手動執行用新的 `--key`；重複使用同一個 key 會回傳既有 run。


## 常用指令

```bash
t3 workflow list
t3 workflow list --status paused
t3 workflow show <run-id>
t3 workflow questions

t3 workflow signal '{"choice":"Merge"}' --run <run-id> --wait approve-merge
t3 workflow signal '{"choice":"Find what grew"}' --run <run-id> --wait growth
t3 workflow resume <run-id>
t3 workflow cancel <run-id>

t3 workflow store list bundle-watch/
t3 workflow store delete bundle-watch/my-project
```

`approve-merge` 可選 `Merge` / `Leave on branch`；`growth` 可選 `Find what grew` / `Accept as new baseline` / `Ignore today`。

## 注意事項

- merge 只在本機 `git merge --no-ff`，**不 push**；要求 main checkout 乾淨且已在 `BASE_REF`，否則拒絕，也不會幫你 stash 或切分支。
- 第一次 `bundle-watch` 只記錄基線；基線只會在縮小時下降，增大要你明確接受，避免慢速膨脹被忽略。
- 量測的是 clone 出來的已 commit 內容，你的工作目錄不会被修改或量測。
- `daily` trigger 若 server 關機或睡眠錯過超過 10 分鐘會跳過；需要穩定排程請 `t3 service install`。
- model slug 是範例值，請以你自己的 **Settings → Providers** 為準。
- 若 T3 對 payload schema 較嚴、`Schema.optional` 無法載入，請移除選填欄位，只保留檔案常數版；功能不變，只是切換專案要改檔案。
