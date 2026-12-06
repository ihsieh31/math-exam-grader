#!/bin/sh
# 安裝「數學考卷批改」：安裝套件、檢查、打包成 Mac App，放到「應用程式」資料夾。
# 重複執行也沒關係，會換成新版本。用 INSTALL_DIR 可以改放的位置。
set -e
cd "$(dirname "$0")/.."
# 從 VS Code、Devin Desktop 這類 Electron 終端執行時，這個變數會讓 Electron 以 Node 模式啟動而失敗
unset ELECTRON_RUN_AS_NODE
DEST="${INSTALL_DIR:-/Applications}"
NAME="數學考卷批改.app"

[ "$(uname)" = Darwin ] || { echo "這個 App 只能裝在 Mac 上。" >&2; exit 1; }
command -v node >/dev/null || { echo "找不到 Node.js。請先安裝 Node.js 22.12 以上（例如 brew install node），再執行一次。" >&2; exit 1; }
node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=12)?0:1)' ||
  { echo "Node.js 版本太舊（$(node -v)），需要 22.12 以上。請先更新（例如 brew upgrade node），再執行一次。" >&2; exit 1; }

echo "== 1/4 安裝套件"
npm ci --no-audit --no-fund
echo "== 2/4 下載 Electron"
npx --no-install install-electron
echo "== 3/4 檢查並打包"
npm run typecheck
npm test
npm run dist
built="$(ls -d release/mac*/"$NAME" | head -1)"
[ -d "$built" ] || { echo "打包失敗：找不到 $NAME" >&2; exit 1; }

echo "== 4/4 放到 $DEST"
mkdir -p "$DEST"
# 舊版還開著時先關掉。批改資料存在 ~/Library/Application Support/數學考卷批改，不會受影響
pkill -f "$DEST/$NAME/Contents/MacOS/" 2>/dev/null && sleep 1 || true
rm -rf "$DEST/$NAME"
ditto "$built" "$DEST/$NAME"
xattr -dr com.apple.quarantine "$DEST/$NAME" 2>/dev/null || true

GRADE="$DEST/$NAME/Contents/Resources/grade"
echo "== 確認 AI 連得上"
"$GRADE" status

cat <<DONE

安裝好了：$DEST/$NAME

開始批改時，把下面這段貼給你的 AI（換掉〔〕裡的內容）：

執行 "$GRADE" help，完整讀它印出的說明並照著做。這次要批改的是：學生考卷〔學生考卷 PDF 的完整路徑〕，解答卷〔解答卷 PDF 的完整路徑〕，考試名稱〔考試名稱〕，用〔4〕格。
DONE
