# Promptoss

AI コーディング CLI（Claude Code, Codex）向けのマルチライン入力パネル VS Code / Cursor 拡張機能。

## 課題

Claude Code CLI は Enter で即送信されるため、複数行のプロンプトを入力しづらい。

## 解決

サイドバーにテキストエリアを設け、自由に編集してから「送信」ボタン（または `Ctrl+Enter`）でターミナルに流し込む。

## 機能

| 機能 | 説明 |
|------|------|
| マルチライン入力 | 改行自由。Enter では送信されない。高さ自動調整（90px〜300px） |
| Ctrl+Enter 送信 | テキストエリア内で送信 |
| ターゲット選択 | Claude / Codex をラジオボタンで切り替え |
| 送信モード | Send + Execute（送信+実行）/ Input Only（入力のみ）を選択可能 |
| CLI モード切替 | Shift+Tab をターミナルに送信（Normal / Accept Edits / Plan） |
| 履歴グループ | グループごとに入力履歴・チャットメッセージを管理 |
| セッション連動 | グループ作成時に `claude -n` でセッション起動、再起動時は `claude --resume` で自動復帰 |
| スラッシュコマンド補完 | `/` 入力でビルトイン（25種）・スキル・プラグイン・プロジェクトコマンドを補完 |
| ファイル補完 | `@` 入力でプロジェクト内ファイルを補完（最大50件） |
| 入力履歴 | グループ別に過去 50 件を保持。↑↓キーまたはポップアップで呼び出し |
| チャット表示 | 送信先・タイムスタンプ付きのメッセージ履歴。選択モードで一括削除可能 |
| フォーカスショートカット | `Ctrl+Shift+L` で入力欄にジャンプ |

## インストール

### 方法 1: VSIX パッケージ（推奨）

```bash
cd promptoss
npm install -g @vscode/vsce
vsce package
```

生成された `.vsix` ファイルを Cursor / VS Code でインストール:

```
Extensions → ··· → Install from VSIX...
```

### 方法 2: 開発モード

1. このフォルダを Cursor / VS Code で開く
2. `F5` で Extension Development Host を起動

## 使い方

1. 左サイドバーの Promptoss アイコンをクリック
2. テキストエリアにプロンプトを入力
3. 送信先（Claude / Codex）を選択
4. `Ctrl+Enter` または「Send」ボタンで送信

### 履歴グループ

- **+** ボタンでグループを作成（同時に `claude -n "グループ名"` でセッション起動）
- グループ切替時、ターミナルがなければ `claude --resume "グループ名"` で自動復帰
- グループごとに入力履歴とチャットメッセージが分離
- **↻** ボタンでセッションを手動復帰（`/resume` コマンド送信）

### チャット履歴の管理

- 選択モード（○ボタン）でメッセージにチェックボックスを表示
- 「Select All」で全選択、「Delete Selected」で一括削除
- 履歴ポップアップから個別削除（× ボタン）も可能

### スラッシュコマンド補完

行頭で `/` を入力するとオートコンプリートが表示されます。以下のソースからコマンドを収集:

- **ビルトイン**: Claude Code 標準コマンド（25種）
- **スキル**: `~/.claude/skills/*/SKILL.md`
- **プラグイン**: `~/.claude/plugins/marketplaces/*/plugins/*/commands/*.md`
- **プロジェクト**: `.claude/commands/*.md`

### ファイル補完

`@` を入力するとプロジェクト内のファイルを検索・補完します（`node_modules` は除外）。

### CLI モード切替

左下の「Mode」ボタンをクリックすると、ターミナルに Shift+Tab を送信し、CLI のモード（Normal → Accept Edits → Plan）を切り替えます。

## キーバインド

| ショートカット | アクション |
|---------------|-----------|
| `Ctrl+Enter` (`Cmd+Enter`) | テキストエリアの内容を送信 |
| `Ctrl+Shift+L` (`Cmd+Shift+L`) | 入力欄にフォーカス |
| `↑` / `↓`（入力欄が空の時） | 履歴をナビゲート |
| `Tab` / `Enter`（補完表示中） | 補完候補を適用 |
| `Escape`（補完表示中） | 補完を閉じる |

## 設定

| 設定 | 説明 | デフォルト |
|------|------|-----------|
| `promptoss.sendMode` | `execute`（送信+実行）/ `inputOnly`（入力のみ） | `execute` |
| `promptoss.defaultTarget` | デフォルトの送信先（`claude` / `codex`） | `claude` |

## 技術ノート

- Bracketed paste mode (`\x1b[200~` ... `\x1b[201~`) で改行を保持したまま CLI に送信
- Shell Integration API でターミナル内の Claude プロセス状態を追跡
- 履歴は `workspaceState` に永続化（ワークスペース単位で保持）
- 旧フォーマットの履歴データは自動でグループ形式に移行
- CSP (Content Security Policy) + nonce でセキュアな Webview 実装
- 依存パッケージなし（VS Code API のみ使用）
