const vscode = require('vscode');
const fs = require('fs');
const path = require('path');

/**
 * Promptoss - Multi-line input panel for AI coding CLIs (Claude Code, Codex)
 */

class PromptossProvider {
  constructor(extensionUri, context, outputChannel) {
    this._extensionUri = extensionUri;
    this._context = context;
    this._output = outputChannel;
    this._view = undefined;
    this._maxHistory = 50;
    this._historyData = this._migrateHistory(context);
    this._claudeRunning = new Map(); // Terminal → boolean
  }

  _migrateHistory(context) {
    const data = context.workspaceState.get('promptoss.historyData', null);
    if (data && data.groups) {
      // Ensure chatMessages exists per group
      if (!data.chatMessages) data.chatMessages = {};
      return data;
    }
    // Migrate from old flat array format
    const oldHistory = context.workspaceState.get('promptoss.history', []);
    const migrated = {
      groups: { Default: oldHistory },
      chatMessages: { Default: [] },
      activeGroup: 'Default',
    };
    context.workspaceState.update('promptoss.historyData', migrated);
    return migrated;
  }

  _saveHistoryData() {
    this._context.workspaceState.update('promptoss.historyData', this._historyData);
  }

  _getActiveItems() {
    const group = this._historyData.activeGroup || 'Default';
    return this._historyData.groups[group] || [];
  }

  _sendHistoryToWebview() {
    this._view?.webview.postMessage({
      type: 'history',
      groups: this._historyData.groups,
      chatMessages: this._historyData.chatMessages || {},
      activeGroup: this._historyData.activeGroup,
    });
  }

  resolveWebviewView(webviewView) {
    this._view = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this._extensionUri],
    };
    webviewView.webview.html = this._getHtml(webviewView.webview);

    webviewView.webview.onDidReceiveMessage((msg) => {
      this._output.appendLine(`[message] type=${msg.type}`);
      try {
        switch (msg.type) {
          case 'send':
            this._sendToTerminal(msg.text, msg.target, msg.sendMode);
            break;
          case 'toggleMode':
            this._toggleTerminalMode(msg.target);
            break;
          case 'getTerminals':
            this._updateTerminalList();
            break;
          case 'getHistory':
            this._sendHistoryToWebview();
            break;
          case 'switchGroup':
            if (this._historyData.groups[msg.group] !== undefined) {
              const prevGroup = this._historyData.activeGroup;
              this._historyData.activeGroup = msg.group;
              this._saveHistoryData();
              this._sendHistoryToWebview();
              // Auto-resume when switching to a non-Default group
              if (msg.group !== prevGroup && msg.group !== 'Default') {
                this._autoResumeForGroup(msg.group);
              } else if (msg.group !== prevGroup && msg.group === 'Default') {
                // For Default, just focus any generic claude terminal if it exists
                const terminal = this._findTerminal('claude');
                if (terminal) terminal.show(false);
              }
            }
            break;
          case 'createGroup':
            if (msg.name && !this._historyData.groups[msg.name]) {
              this._historyData.groups[msg.name] = [];
              if (!this._historyData.chatMessages) this._historyData.chatMessages = {};
              this._historyData.chatMessages[msg.name] = [];
              this._historyData.activeGroup = msg.name;
              this._saveHistoryData();
              this._sendHistoryToWebview();
            }
            break;
          case 'deleteGroup':
            if (msg.group && msg.group !== 'Default' && this._historyData.groups[msg.group] !== undefined) {
              delete this._historyData.groups[msg.group];
              if (this._historyData.chatMessages) delete this._historyData.chatMessages[msg.group];
              if (this._historyData.activeGroup === msg.group) {
                this._historyData.activeGroup = 'Default';
              }
              this._saveHistoryData();
              this._sendHistoryToWebview();
            }
            break;
          case 'saveChatMessages':
            {
              if (!this._historyData.chatMessages) this._historyData.chatMessages = {};
              const group = msg.group || this._historyData.activeGroup;
              this._historyData.chatMessages[group] = msg.messages || [];
              this._saveHistoryData();
            }
            break;
          case 'deleteHistoryItem':
            {
              const group = msg.group || this._historyData.activeGroup;
              const items = this._historyData.groups[group];
              if (items && msg.index >= 0 && msg.index < items.length) {
                items.splice(msg.index, 1);
                this._saveHistoryData();
                this._sendHistoryToWebview();
              }
            }
            break;
          case 'clearAllMessages':
            {
              const group = msg.group || this._historyData.activeGroup;
              vscode.window.showWarningMessage(
                `Clear all messages in "${group}"?`,
                { modal: true },
                'Clear All'
              ).then((choice) => {
                if (choice === 'Clear All') {
                  if (this._historyData.groups[group]) {
                    this._historyData.groups[group] = [];
                  }
                  if (this._historyData.chatMessages && this._historyData.chatMessages[group]) {
                    this._historyData.chatMessages[group] = [];
                  }
                  this._saveHistoryData();
                  this._sendHistoryToWebview();
                  this._view?.webview.postMessage({ type: 'chatCleared' });
                }
              });
            }
            break;
          case 'deleteSelectedMessages':
            {
              const group = msg.group || this._historyData.activeGroup;
              const indices = (msg.indices || []).sort((a, b) => b - a); // descending
              const chatMsgs = this._historyData.chatMessages?.[group];
              if (chatMsgs) {
                for (const idx of indices) {
                  if (idx >= 0 && idx < chatMsgs.length) {
                    chatMsgs.splice(idx, 1);
                  }
                }
              }
              this._saveHistoryData();
              this._sendHistoryToWebview();
              this._view?.webview.postMessage({ type: 'chatCleared' });
            }
            break;
          case 'promptCreateGroup':
            vscode.window.showInputBox({ prompt: 'New group name (also used as Claude session name)', placeHolder: 'e.g. Feature A' }).then(async (name) => {
              if (name && name.trim()) {
                const trimmed = name.trim();
                if (!this._historyData.groups[trimmed]) {
                  this._historyData.groups[trimmed] = [];
                  if (!this._historyData.chatMessages) this._historyData.chatMessages = {};
                  this._historyData.chatMessages[trimmed] = [];
                  this._historyData.activeGroup = trimmed;
                  this._saveHistoryData();
                  this._sendHistoryToWebview();
                  // Launch a new Claude session named after the group
                  this._launchNamedSession(trimmed);
                }
              }
            });
            break;
          case 'promptDeleteGroup':
            {
              const groupName = msg.group;
              if (groupName && groupName !== 'Default') {
                vscode.window.showWarningMessage(
                  `Delete group "${groupName}" and all its history?`,
                  { modal: true },
                  'Delete'
                ).then((choice) => {
                  if (choice === 'Delete') {
                    delete this._historyData.groups[groupName];
                    if (this._historyData.chatMessages) delete this._historyData.chatMessages[groupName];
                    if (this._historyData.activeGroup === groupName) {
                      this._historyData.activeGroup = 'Default';
                    }
                    this._saveHistoryData();
                    this._sendHistoryToWebview();
                  }
                });
              }
            }
            break;
          case 'resumeSession':
            {
              const groupName = msg.group;
              if (groupName) {
                const terminal = this._findTerminal('claude');
                if (terminal) {
                  // Inside a running session, use /resume slash command
                  const resumeArg = groupName === 'Default' ? '' : ` ${groupName}`;
                  this._output.appendLine(`[resume] sending /resume${resumeArg}`);
                  terminal.show(false);
                  terminal.sendText(`/resume${resumeArg}`, true);
                } else {
                  // No terminal: launch claude --resume with the group name
                  const resumeFlag = groupName === 'Default' ? '--resume' : `--resume "${groupName}"`;
                  const terminalName = groupName === 'Default' ? 'Claude Code' : `Claude: ${groupName}`;
                  this._output.appendLine(`[resume] launching: claude ${resumeFlag}`);
                  const newTerminal = vscode.window.createTerminal({ name: terminalName });
                  this._claudeRunning.set(newTerminal, true);
                  newTerminal.show();
                  this._delay(1500).then(() => {
                    newTerminal.sendText(`claude ${resumeFlag}`, true);
                  });
                }
              }
            }
            break;
          case 'getSlashCommands':
            this._scanSlashCommands().then((cmds) => {
              this._view?.webview.postMessage({ type: 'slashCommands', items: cmds });
            });
            break;
          case 'getFiles':
            this._scanProjectFiles(msg.query).then((files) => {
              this._view?.webview.postMessage({ type: 'files', items: files });
            });
            break;
          case 'getSettings':
            this._sendSettings();
            break;
        }
      } catch (err) {
        this._output.appendLine(`[error] ${err.message}\n${err.stack}`);
        vscode.window.showErrorMessage(`Promptoss error: ${err.message}`);
      }
    });

    // Track Claude CLI execution state via Shell Integration API
    vscode.window.onDidStartTerminalShellExecution?.((e) => {
      const cmd = e.execution?.commandLine?.value || '';
      if (/\bclaude\b/.test(cmd)) {
        this._claudeRunning.set(e.terminal, true);
        this._output.appendLine(`[shell-integration] claude started in "${e.terminal.name}"`);
      }
    });

    vscode.window.onDidEndTerminalShellExecution?.((e) => {
      const cmd = e.execution?.commandLine?.value || '';
      if (/\bclaude\b/.test(cmd)) {
        this._claudeRunning.set(e.terminal, false);
        this._output.appendLine(`[shell-integration] claude ended in "${e.terminal.name}"`);
      }
    });

    // Update terminal list when terminals change
    vscode.window.onDidOpenTerminal(() => this._updateTerminalList());
    vscode.window.onDidCloseTerminal((t) => {
      this._claudeRunning.delete(t);
      this._updateTerminalList();
    });
    vscode.window.onDidChangeActiveTerminal(() => this._updateTerminalList());

    // Watch for settings changes
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('promptoss')) {
        this._sendSettings();
      }
    });
  }

  _sendSettings() {
    const config = vscode.workspace.getConfiguration('promptoss');
    this._view?.webview.postMessage({
      type: 'settings',
      sendMode: config.get('sendMode', 'execute'),
      defaultTarget: config.get('defaultTarget', 'claude'),
    });
  }

  _updateTerminalList() {
    const allTerminals = vscode.window.terminals;
    const claudeTerminals = allTerminals
      .filter((t) => t.name.toLowerCase().includes('claude'))
      .map((t, i) => ({
        name: t.name,
        index: i,
        isActive: t === vscode.window.activeTerminal,
      }));
    const codexTerminals = allTerminals
      .filter((t) => t.name.toLowerCase().includes('codex'))
      .map((t, i) => ({
        name: t.name,
        index: i,
        isActive: t === vscode.window.activeTerminal,
      }));
    this._view?.webview.postMessage({
      type: 'terminals',
      claude: claudeTerminals,
      codex: codexTerminals,
    });
  }

  _isClaudeRunning(terminal) {
    // If Shell Integration has tracked this terminal, use that state
    if (this._claudeRunning.has(terminal)) {
      return this._claudeRunning.get(terminal);
    }
    // Fallback: unknown state (e.g. after Cursor restart) — assume not running to be safe
    return false;
  }

  _findTerminal(target, { requireRunning = true } = {}) {
    const allTerminals = vscode.window.terminals;
    if (target === 'codex') {
      return allTerminals.find((t) => t.name.toLowerCase().includes('codex'));
    }
    const isRunning = (t) => !requireRunning || this._isClaudeRunning(t);
    // For Claude: try to match the active group's named terminal first
    const activeGroup = this._historyData.activeGroup || 'Default';
    if (activeGroup !== 'Default') {
      const groupTerminalName = `Claude: ${activeGroup}`.toLowerCase();
      const match = allTerminals.find((t) => t.name.toLowerCase() === groupTerminalName && isRunning(t));
      if (match) return match;
    }
    // Fallback: any claude terminal (prefer unnamed / generic ones)
    return allTerminals.find((t) => {
      const name = t.name.toLowerCase();
      return name.includes('claude') && !name.startsWith('claude:') && isRunning(t);
    }) || allTerminals.find((t) => t.name.toLowerCase().includes('claude') && isRunning(t));
  }

  _findTerminalByName(target) {
    // Find terminal by name only (ignoring running state) — used for re-launching claude
    const allTerminals = vscode.window.terminals;
    const activeGroup = this._historyData.activeGroup || 'Default';
    if (activeGroup !== 'Default') {
      const groupTerminalName = `Claude: ${activeGroup}`.toLowerCase();
      const match = allTerminals.find((t) => t.name.toLowerCase() === groupTerminalName);
      if (match) return match;
    }
    return allTerminals.find((t) => {
      const name = t.name.toLowerCase();
      return name.includes('claude') && !name.startsWith('claude:');
    }) || allTerminals.find((t) => t.name.toLowerCase().includes('claude'));
  }

  _toggleTerminalMode(target) {
    target = target || 'claude';
    const terminal = this._findTerminal(target);
    if (!terminal) {
      vscode.window.showWarningMessage(`No ${target} terminal found. Start a session first.`);
      return;
    }
    // Send Shift+Tab escape sequence to toggle plan/code mode
    this._output.appendLine(`[mode] toggling mode in terminal="${terminal.name}"`);
    terminal.sendText('\x1b[Z', false);
  }

  async _sendToTerminal(text, target, sendMode) {
    if (!text.trim()) return;

    target = target || 'claude';
    const allTerminals = vscode.window.terminals;
    this._output.appendLine(`[send] target=${target}, terminals=${allTerminals.length}`);

    let terminal = this._findTerminal(target);

    if (!terminal) {
      const activeGroup = this._historyData.activeGroup || 'Default';
      const isCodex = target === 'codex';

      // Check if a terminal exists but Claude is not running in it
      const stoppedTerminal = !isCodex ? this._findTerminalByName(target) : null;
      if (stoppedTerminal) {
        // Re-launch claude in the existing terminal
        const useSessionName = activeGroup !== 'Default';
        const cliCommand = useSessionName ? `claude --resume "${activeGroup}"` : 'claude';
        this._output.appendLine(`[send] Claude not running in "${stoppedTerminal.name}", re-launching: ${cliCommand}`);
        stoppedTerminal.show();
        stoppedTerminal.sendText(cliCommand, true);
        this._claudeRunning.set(stoppedTerminal, true);
        terminal = stoppedTerminal;
        await this._delay(3000);
      } else {
        // No terminal at all — create a new one
        const baseName = isCodex ? 'codex' : 'claude';
        const useSessionName = !isCodex && activeGroup !== 'Default';
        const terminalName = isCodex ? 'Codex CLI' : (useSessionName ? `Claude: ${activeGroup}` : 'Claude Code');
        const cliCommand = useSessionName ? `claude --resume "${activeGroup}"` : baseName;
        this._output.appendLine(`[send] No terminal found, launching: ${cliCommand}`);
        terminal = vscode.window.createTerminal({ name: terminalName });
        this._claudeRunning.set(terminal, true);
        terminal.show();
        await this._delay(1500);
        terminal.sendText(cliCommand, true);
        await this._delay(3000);
      }
    }

    this._output.appendLine(`[send] terminal="${terminal.name}", mode=${sendMode}, text length=${text.length}`);

    // Use bracketed paste mode
    const bracketStart = '\x1b[200~';
    const bracketEnd = '\x1b[201~';
    const shouldExecute = sendMode === 'execute';
    // Activate the terminal so it can receive input reliably
    terminal.show(false);
    // Send text with bracketed paste (without trailing newline)
    terminal.sendText(bracketStart + text + bracketEnd, false);
    // Send Enter separately after a delay to let CLI process the paste
    if (shouldExecute) {
      await this._delay(300);
      terminal.sendText('\r', false);
    }

    this._output.appendLine('[send] sendText completed');

    // Add to history (active group)
    const activeGroup = this._historyData.activeGroup || 'Default';
    if (!this._historyData.groups[activeGroup]) {
      this._historyData.groups[activeGroup] = [];
    }
    const items = this._historyData.groups[activeGroup];
    if (items[0] !== text) {
      items.unshift(text);
      if (items.length > this._maxHistory) {
        items.pop();
      }
      this._saveHistoryData();
    }

    this._view?.webview.postMessage({ type: 'sent', text: text, target: target });

    vscode.window.showInformationMessage(
      `Sent to ${target === 'codex' ? 'Codex' : 'Claude'}: ${terminal.name}`,
    );
  }

  _delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async _launchNamedSession(sessionName) {
    const terminalName = `Claude: ${sessionName}`;
    this._output.appendLine(`[session] launching named session: ${sessionName}`);
    const terminal = vscode.window.createTerminal({ name: terminalName });
    this._claudeRunning.set(terminal, true);
    terminal.show();
    await this._delay(1500);
    terminal.sendText(`claude -n "${sessionName}"`, true);
    this._view?.webview.postMessage({ type: 'resetCliMode' });
  }

  async _autoResumeForGroup(groupName) {
    const groupTerminalName = `Claude: ${groupName}`.toLowerCase();
    const allTerminals = vscode.window.terminals;
    const existing = allTerminals.find((t) => t.name.toLowerCase() === groupTerminalName);

    if (existing) {
      if (this._isClaudeRunning(existing)) {
        // Terminal exists and Claude is running — just focus it
        this._output.appendLine(`[resume] focusing existing terminal for group: ${groupName}`);
        existing.show(false);
      } else {
        // Terminal exists but Claude stopped — re-launch
        this._output.appendLine(`[resume] claude stopped in "${existing.name}", re-launching for group: ${groupName}`);
        existing.show(false);
        existing.sendText(`claude --resume "${groupName}"`, true);
        this._claudeRunning.set(existing, true);
      }
    } else {
      // No terminal — launch claude --resume to restore the session
      const terminalName = `Claude: ${groupName}`;
      this._output.appendLine(`[resume] auto-resuming session for group: ${groupName}`);
      const terminal = vscode.window.createTerminal({ name: terminalName });
      this._claudeRunning.set(terminal, true);
      terminal.show();
      await this._delay(1500);
      terminal.sendText(`claude --resume "${groupName}"`, true);
    }
  }

  async _scanProjectFiles(query) {
    const files = [];
    const workspaceFolders = vscode.workspace.workspaceFolders;
    if (!workspaceFolders) return files;

    query = (query || '').toLowerCase();

    try {
      // Use VS Code's findFiles API for efficiency
      const pattern = query ? `**/*${query}*` : '**/*';
      const uris = await vscode.workspace.findFiles(pattern, '**/node_modules/**', 50);
      for (const uri of uris) {
        const rel = vscode.workspace.asRelativePath(uri);
        files.push({ path: rel, name: path.basename(rel) });
      }
      files.sort((a, b) => a.path.localeCompare(b.path));
    } catch (err) {
      this._output.appendLine(`[files] scan error: ${err.message}`);
    }

    return files;
  }

  _loadBuiltinCommands() {
    try {
      const builtinsPath = path.join(__dirname, 'builtins.json');
      const data = fs.readFileSync(builtinsPath, 'utf8');
      const builtins = JSON.parse(data);
      return builtins.map(c => ({ ...c, source: 'builtin' }));
    } catch (err) {
      this._output.appendLine(`[slash] failed to load builtins.json: ${err.message}`);
      return [];
    }
  }

  async _scanSlashCommands() {
    const builtins = this._loadBuiltinCommands();
    const commands = [];
    const homeDir = process.env.USERPROFILE || process.env.HOME || '';
    const claudeDir = path.join(homeDir, '.claude');

    // 1) Skills: ~/.claude/skills/*/SKILL.md
    try {
      const skillsDir = path.join(claudeDir, 'skills');
      const skillDirs = fs.readdirSync(skillsDir, { withFileTypes: true })
        .filter(d => d.isDirectory());
      for (const dir of skillDirs) {
        const skillFile = path.join(skillsDir, dir.name, 'SKILL.md');
        try {
          const content = fs.readFileSync(skillFile, 'utf8');
          const desc = this._parseFrontmatterDesc(content);
          commands.push({ cmd: '/' + dir.name, desc: desc || 'Custom skill', source: 'skill' });
        } catch (_) { /* no SKILL.md */ }
      }
    } catch (_) { /* no skills dir */ }

    // 2) Plugin commands: ~/.claude/plugins/marketplaces/*/plugins/*/commands/*.md
    try {
      const marketDir = path.join(claudeDir, 'plugins', 'marketplaces');
      const markets = fs.readdirSync(marketDir, { withFileTypes: true }).filter(d => d.isDirectory());
      for (const market of markets) {
        const pluginsBase = path.join(marketDir, market.name, 'plugins');
        let pluginTypes;
        try { pluginTypes = fs.readdirSync(pluginsBase, { withFileTypes: true }).filter(d => d.isDirectory()); } catch (_) { continue; }
        for (const pType of pluginTypes) {
          const pluginDirs = path.join(pluginsBase, pType.name);
          let plugins;
          try { plugins = fs.readdirSync(pluginDirs, { withFileTypes: true }).filter(d => d.isDirectory()); } catch (_) { continue; }
          for (const plugin of plugins) {
            const cmdsDir = path.join(pluginDirs, plugin.name, 'commands');
            let cmdFiles;
            try { cmdFiles = fs.readdirSync(cmdsDir).filter(f => f.endsWith('.md')); } catch (_) { continue; }
            for (const file of cmdFiles) {
              const name = file.replace(/\.md$/, '');
              const content = fs.readFileSync(path.join(cmdsDir, file), 'utf8');
              const desc = this._parseFrontmatterDesc(content);
              commands.push({ cmd: '/' + name, desc: desc || `Plugin: ${plugin.name}`, source: 'plugin' });
            }
          }
        }
      }
    } catch (_) { /* no plugins dir */ }

    // 3) Project-level commands: .claude/commands/*.md
    const workspaceFolders = vscode.workspace.workspaceFolders;
    if (workspaceFolders) {
      for (const folder of workspaceFolders) {
        const projCmdsDir = path.join(folder.uri.fsPath, '.claude', 'commands');
        try {
          const files = fs.readdirSync(projCmdsDir).filter(f => f.endsWith('.md'));
          for (const file of files) {
            const name = file.replace(/\.md$/, '');
            const content = fs.readFileSync(path.join(projCmdsDir, file), 'utf8');
            const desc = this._parseFrontmatterDesc(content);
            commands.push({ cmd: '/' + name, desc: desc || 'Project command', source: 'project' });
          }
        } catch (_) { /* no project commands */ }
      }
    }

    // Deduplicate: custom commands override builtins with the same name
    const seen = new Set();
    const unique = [];
    for (const c of commands) {
      if (!seen.has(c.cmd)) {
        seen.add(c.cmd);
        unique.push(c);
      }
    }
    for (const c of builtins) {
      if (!seen.has(c.cmd)) {
        seen.add(c.cmd);
        unique.push(c);
      }
    }

    this._output.appendLine(`[slash] scanned ${unique.length} commands (${builtins.length} builtin, ${commands.length} custom)`);
    return unique;
  }

  _parseFrontmatterDesc(content) {
    const match = content.match(/^---\s*\n([\s\S]*?)\n---/);
    if (!match) return null;
    const fm = match[1];
    const single = fm.match(/^description:\s*(.+)$/m);
    if (single) {
      const val = single[1].trim().replace(/^["']|["']$/g, '');
      if (val && val !== '>') return val;
    }
    const multi = fm.match(/^description:\s*[>|]?\s*\n((?:[ \t]+.+\n?)+)/m);
    if (multi) {
      return multi[1].split('\n').map(l => l.trim()).filter(Boolean).join(' ').substring(0, 80);
    }
    return null;
  }

  focusInput() {
    if (this._view) {
      this._view.show(true);
      this._view.webview.postMessage({ type: 'focus' });
    }
  }

  sendFromShortcut() {
    if (this._view) {
      this._view.webview.postMessage({ type: 'triggerSend' });
    }
  }

  toggleModeFromShortcut() {
    if (this._view) {
      this._view.webview.postMessage({ type: 'triggerToggleMode' });
    }
  }

  _getHtml(webview) {
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this._extensionUri, 'src', 'webview.js')
    );
    const nonce = getNonce();
    return /*html*/ `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size);
    color: var(--vscode-foreground);
    background: var(--vscode-sideBar-background);
    display: flex;
    flex-direction: column;
    height: 100vh;
    overflow: hidden;
  }

  /* --- Target selector (top bar) --- */
  .top-bar {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 6px 8px;
    flex-shrink: 0;
    border-bottom: 1px solid var(--vscode-panel-border);
    flex-wrap: wrap;
  }
  .target-selector {
    display: flex;
    align-items: center;
    gap: 2px;
    font-size: 11px;
  }
  .target-selector label {
    display: flex;
    align-items: center;
    gap: 3px;
    cursor: pointer;
    padding: 2px 8px;
    border-radius: 3px;
    border: 1px solid transparent;
    transition: all 0.15s;
  }
  .target-selector label:hover {
    background: var(--vscode-list-hoverBackground);
  }
  .target-selector input[type="radio"] {
    accent-color: #D4A27F;
    margin: 0;
  }
  .target-selector label.active {
    background: #C47B5B;
    color: #fff;
    border-color: #C47B5B;
  }
  .top-controls {
    margin-left: auto;
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 11px;
  }
  .mode-toggle select {
    padding: 1px 4px;
    font-size: 11px;
    background: var(--vscode-dropdown-background);
    color: var(--vscode-dropdown-foreground);
    border: 1px solid var(--vscode-dropdown-border);
    border-radius: 3px;
    outline: none;
  }
  .bottom-left {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  /* --- Group bar (always visible) --- */
  .group-bar {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 4px 8px;
    border-bottom: 1px solid var(--vscode-panel-border);
    flex-shrink: 0;
    background: var(--vscode-sideBar-background);
  }
  .group-bar select {
    flex: 1;
    min-width: 0;
    padding: 2px 4px;
    font-size: 11px;
    background: var(--vscode-dropdown-background);
    color: var(--vscode-dropdown-foreground);
    border: 1px solid var(--vscode-dropdown-border);
    border-radius: 3px;
    outline: none;
  }
  .group-btn {
    padding: 2px 6px;
    font-size: 11px;
    cursor: pointer;
    border-radius: 3px;
    border: 1px solid var(--vscode-button-secondaryBackground);
    background: var(--vscode-button-secondaryBackground);
    color: var(--vscode-button-secondaryForeground);
    white-space: nowrap;
    line-height: 1;
  }
  .group-btn:hover {
    background: var(--vscode-button-secondaryHoverBackground);
  }
  .group-btn.btn-danger {
    color: #E07A5F;
  }
  .group-resume {
    font-size: 13px;
    padding: 1px 5px;
  }
  .group-separator {
    width: 1px;
    height: 14px;
    background: var(--vscode-panel-border);
    margin: 0 2px;
  }

  /* --- Selection action bar --- */
  .select-bar {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 4px;
    padding: 4px 8px;
    border-bottom: 1px solid var(--vscode-panel-border);
    background: rgba(196, 123, 91, 0.12);
    flex-shrink: 0;
  }

  /* --- Selection mode checkboxes on chat messages --- */
  .chat-msg {
    position: relative;
  }
  .chat-msg .msg-checkbox {
    display: none;
  }
  .chat-area.select-mode .chat-msg {
    cursor: pointer;
    padding-right: 30px;
  }
  .chat-area.select-mode .chat-msg .msg-checkbox {
    display: block;
    position: absolute;
    right: 8px;
    top: 50%;
    transform: translateY(-50%);
    width: 18px;
    height: 18px;
    border: 2px solid rgba(255,255,255,0.35);
    border-radius: 50%;
    background: transparent;
    cursor: pointer;
    transition: all 0.15s;
  }
  .chat-area.select-mode .chat-msg .msg-checkbox.checked {
    background: #E07A5F;
    border-color: #E07A5F;
  }
  .chat-area.select-mode .chat-msg .msg-checkbox.checked::after {
    content: '\\2713';
    color: #fff;
    font-size: 12px;
    font-weight: bold;
    display: flex;
    align-items: center;
    justify-content: center;
    height: 100%;
  }
  .chat-msg.selected-msg {
    background: rgba(224, 122, 95, 0.2) !important;
    color: #fff !important;
    outline: 2px solid #E07A5F;
    outline-offset: -2px;
  }

  /* --- Chat history area --- */
  .chat-area {
    flex: 1;
    overflow-y: auto;
    padding: 8px;
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-height: 0;
  }
  .chat-area:empty::before {
    content: 'No messages yet. Type below and send.';
    opacity: 0.4;
    font-size: 12px;
    text-align: center;
    margin-top: 20px;
  }
  .chat-msg {
    padding: 6px 10px;
    border-radius: 6px;
    font-size: 12px;
    max-width: 95%;
    word-wrap: break-word;
    white-space: pre-wrap;
    line-height: 1.4;
  }
  .chat-msg.user {
    background: rgba(255, 255, 255, 0.06);
    color: #e0e0e0;
    border: 1px solid rgba(255, 255, 255, 0.15);
    align-self: flex-end;
    border-bottom-right-radius: 2px;
  }
  .chat-msg .msg-meta {
    font-size: 10px;
    opacity: 0.7;
    margin-bottom: 2px;
    display: flex;
    justify-content: space-between;
  }
  .chat-msg .msg-target {
    font-weight: bold;
    text-transform: uppercase;
    font-size: 9px;
    letter-spacing: 0.5px;
  }

  /* --- Input area (bottom) --- */
  .input-section {
    flex-shrink: 0;
    border-top: 1px solid var(--vscode-panel-border);
    padding: 8px;
    background: var(--vscode-sideBar-background);
    position: relative;
  }
  .input-area {
    display: flex;
    flex-direction: column;
  }
  textarea {
    width: 100%;
    min-height: 90px;
    max-height: 300px;
    resize: vertical;
    overflow-y: auto;
    padding: 8px;
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: var(--vscode-editor-font-size, 13px);
    line-height: 1.5;
    color: var(--vscode-input-foreground);
    background: var(--vscode-input-background);
    border: 1px solid var(--vscode-input-border, var(--vscode-panel-border));
    border-radius: 4px;
    outline: none;
    tab-size: 2;
  }
  textarea:focus {
    border-color: #D4A27F;
  }
  textarea::placeholder {
    color: var(--vscode-input-placeholderForeground);
  }

  .bottom-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-top: 4px;
  }
  .hint {
    font-size: 11px;
    opacity: 0.6;
  }
  .actions {
    display: flex;
    gap: 4px;
  }
  button {
    padding: 4px 12px;
    font-size: 12px;
    cursor: pointer;
    border-radius: 3px;
    border: none;
    outline: none;
  }
  .btn-send {
    background: #C47B5B;
    color: #fff;
  }
  .btn-send:hover { background: #B06A4A; }
  .btn-secondary {
    background: var(--vscode-button-secondaryBackground);
    color: var(--vscode-button-secondaryForeground);
  }
  .btn-secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }

  /* --- Popups --- */
  .slash-popup, .file-popup {
    display: none;
    position: absolute;
    left: 8px;
    right: 8px;
    bottom: 100%;
    margin-bottom: 4px;
    max-height: 200px;
    overflow-y: auto;
    background: var(--vscode-editorWidget-background);
    border: 1px solid var(--vscode-editorWidget-border, var(--vscode-panel-border));
    border-radius: 4px;
    box-shadow: 0 -2px 8px rgba(0,0,0,0.3);
    z-index: 20;
  }
  .slash-popup.show, .file-popup.show { display: block; }
  .slash-item, .file-item {
    padding: 5px 10px;
    font-size: 12px;
    cursor: pointer;
    display: flex;
    align-items: baseline;
    gap: 8px;
    border-bottom: 1px solid var(--vscode-panel-border);
  }
  .slash-item:last-child, .file-item:last-child { border-bottom: none; }
  .slash-item:hover, .slash-item.selected,
  .file-item:hover, .file-item.selected {
    background: var(--vscode-list-hoverBackground);
  }
  .slash-item .cmd {
    font-weight: bold;
    white-space: nowrap;
    color: var(--vscode-textLink-foreground);
  }
  .slash-item .desc, .file-item .desc {
    opacity: 0.7;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .file-item .fname {
    font-weight: bold;
    white-space: nowrap;
    color: var(--vscode-textLink-foreground);
  }
  .file-item .fpath {
    opacity: 0.5;
    font-size: 11px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .history-popup {
    display: none;
    position: absolute;
    bottom: 100%;
    margin-bottom: 4px;
    left: 8px;
    right: 8px;
    max-height: 220px;
    background: var(--vscode-editorWidget-background);
    border: 1px solid var(--vscode-editorWidget-border, var(--vscode-panel-border));
    border-radius: 4px;
    box-shadow: 0 -2px 8px rgba(0,0,0,0.3);
    z-index: 10;
    display: none;
    flex-direction: column;
  }
  .history-popup.show { display: flex; }

  .history-items {
    overflow-y: auto;
    flex: 1;
    min-height: 0;
  }
  .history-item {
    padding: 5px 10px;
    font-size: 12px;
    cursor: pointer;
    display: flex;
    align-items: center;
    gap: 6px;
    border-bottom: 1px solid var(--vscode-panel-border);
  }
  .history-item:hover {
    background: var(--vscode-list-hoverBackground);
  }
  .history-item:last-child { border-bottom: none; }
  .history-item .history-text {
    flex: 1;
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .history-item .history-del {
    flex-shrink: 0;
    width: 18px;
    height: 18px;
    padding: 0;
    font-size: 12px;
    line-height: 18px;
    text-align: center;
    border: none;
    background: transparent;
    color: var(--vscode-foreground);
    opacity: 0;
    cursor: pointer;
    border-radius: 3px;
    transition: opacity 0.1s;
  }
  .history-item:hover .history-del { opacity: 0.5; }
  .history-item .history-del:hover { opacity: 1; background: var(--vscode-button-secondaryBackground); }

  .history-empty {
    padding: 12px;
    text-align: center;
    opacity: 0.5;
    font-size: 12px;
  }
</style>
</head>
<body>

  <!-- Top bar: target selector + mode + send mode -->
  <div class="top-bar">
    <div class="target-selector">
      <label id="labelClaude" class="active">
        <input type="radio" name="target" value="claude" checked> Claude
      </label>
      <label id="labelCodex">
        <input type="radio" name="target" value="codex"> Codex
      </label>
    </div>
    <div class="top-controls">
      <div class="mode-toggle">
        <select id="sendModeSelect" title="Send mode">
          <option value="execute">Send + Execute</option>
          <option value="inputOnly">Input Only</option>
        </select>
      </div>
    </div>
  </div>

  <!-- Group bar (always visible) -->
  <div class="group-bar" id="groupBar">
    <select id="groupSelect" title="History group"></select>
    <button id="groupAddBtn" class="group-btn" title="New group">+</button>
    <button id="groupDelBtn" class="group-btn btn-danger" title="Delete group" style="display:none">&times;</button>
    <button id="groupResumeBtn" class="group-btn group-resume" title="Resume session for this group">&#x21bb;</button>
    <span class="group-separator"></span>
    <button id="selectModeBtn" class="group-btn" title="Select messages to delete">&#x25CB;</button>
    <button id="clearAllBtn" class="group-btn btn-danger" title="Clear all messages">Clear</button>
  </div>
  <!-- Selection action bar (shown in select mode) -->
  <div class="select-bar" id="selectBar" style="display:none">
    <button id="selectAllBtn" class="group-btn">Select All</button>
    <button id="deleteSelectedBtn" class="group-btn btn-danger">Delete Selected</button>
    <button id="cancelSelectBtn" class="group-btn">Cancel</button>
  </div>

  <!-- Chat history -->
  <div class="chat-area" id="chatArea"></div>

  <!-- Input section (bottom) -->
  <div class="input-section">
    <div class="slash-popup" id="slashPopup"></div>
    <div class="file-popup" id="filePopup"></div>
    <div class="history-popup" id="historyPopup"></div>

    <div class="input-area">
      <textarea
        id="input"
        placeholder="Type your prompt here...&#10;Ctrl+Enter to send | / for commands | @ for files"
        spellcheck="false"
      ></textarea>
    </div>

    <div class="bottom-bar">
      <div class="bottom-left">
        <button class="btn-secondary" id="cliModeBtn" title="Send Shift+Tab to toggle CLI mode (Normal / Accept Edits / Plan)">Mode &#x21C5;</button>
        <span class="hint">Ctrl+Enter: send</span>
      </div>
      <div class="actions">
        <button class="btn-send" id="sendBtn">Send &#x25b6;</button>
      </div>
    </div>
  </div>

<script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }
}

function getNonce() {
  let text = '';
  const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  for (let i = 0; i < 32; i++) {
    text += possible.charAt(Math.floor(Math.random() * possible.length));
  }
  return text;
}

function activate(context) {
  const outputChannel = vscode.window.createOutputChannel('Promptoss');
  outputChannel.appendLine('[activate] extension activated');
  const provider = new PromptossProvider(context.extensionUri, context, outputChannel);

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('promptoss.panel', provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('promptoss.focus', () => {
      provider.focusInput();
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('promptoss.send', () => {
      provider.sendFromShortcut();
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('promptoss.toggleMode', () => {
      provider.toggleModeFromShortcut();
    }),
  );
}

function deactivate() {}

module.exports = { activate, deactivate };
