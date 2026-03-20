(function () {
  var vscode = acquireVsCodeApi();
  var input = document.getElementById('input');
  var sendBtn = document.getElementById('sendBtn');
  var historyPopup = document.getElementById('historyPopup');
  var slashPopup = document.getElementById('slashPopup');
  var filePopup = document.getElementById('filePopup');
  var chatArea = document.getElementById('chatArea');
  var sendModeSelect = document.getElementById('sendModeSelect');
  var labelClaude = document.getElementById('labelClaude');
  var labelCodex = document.getElementById('labelCodex');
  var cliModeBtn = document.getElementById('cliModeBtn');
  var groupSelect = document.getElementById('groupSelect');
  var groupAddBtn = document.getElementById('groupAddBtn');
  var groupDelBtn = document.getElementById('groupDelBtn');
  var groupResumeBtn = document.getElementById('groupResumeBtn');
  var selectModeBtn = document.getElementById('selectModeBtn');
  var clearAllBtn = document.getElementById('clearAllBtn');
  var selectBar = document.getElementById('selectBar');
  var selectAllBtn = document.getElementById('selectAllBtn');
  var deleteSelectedBtn = document.getElementById('deleteSelectedBtn');
  var cancelSelectBtn = document.getElementById('cancelSelectBtn');

  var historyGroups = {};
  var chatMessagesPerGroup = {};
  var historyActiveGroup = 'Default';
  var isSelectMode = false;
  var historyIndex = -1;
  var currentTarget = 'claude';
  var currentSendMode = 'execute';

  // All slash commands are loaded dynamically from extension.js
  var allCommands = [];

  var slashSelectedIndex = -1;
  var slashFiltered = [];

  // File autocomplete state
  var fileSelectedIndex = -1;
  var fileFiltered = [];
  var fileDebounceTimer = null;

  // Request initial data
  vscode.postMessage({ type: 'getTerminals' });
  vscode.postMessage({ type: 'getHistory' });
  vscode.postMessage({ type: 'getSlashCommands' });
  vscode.postMessage({ type: 'getSettings' });


  function saveChatMessagesToExtension() {
    var msgs = [];
    chatArea.querySelectorAll('.chat-msg').forEach(function (el) {
      msgs.push({
        text: el.dataset.text || '',
        target: el.dataset.target || 'claude',
        time: el.dataset.time || '',
      });
    });
    vscode.postMessage({
      type: 'saveChatMessages',
      group: historyActiveGroup,
      messages: msgs,
    });
  }

  function loadChatMessages() {
    chatArea.innerHTML = '';
    var msgs = chatMessagesPerGroup[historyActiveGroup] || [];
    if (msgs.length > 0) {
      for (var i = 0; i < msgs.length; i++) {
        appendChatMessage(msgs[i].text, msgs[i].target, msgs[i].time, true);
      }
    } else {
      // Fallback: show prompt history if chatMessages is empty
      var history = historyGroups[historyActiveGroup] || [];
      for (var i = 0; i < history.length; i++) {
        appendChatMessage(history[i], 'claude', '', true);
      }
    }
  }

  function appendChatMessage(text, target, time, skipSave) {
    var div = document.createElement('div');
    div.className = 'chat-msg user';
    div.dataset.text = text;
    div.dataset.target = target || 'claude';
    div.dataset.time = time || new Date().toLocaleTimeString();

    var meta = document.createElement('div');
    meta.className = 'msg-meta';

    var targetSpan = document.createElement('span');
    targetSpan.className = 'msg-target';
    targetSpan.textContent = (target || 'claude').toUpperCase();

    var timeSpan = document.createElement('span');
    timeSpan.textContent = div.dataset.time;

    var checkbox = document.createElement('span');
    checkbox.className = 'msg-checkbox';

    meta.appendChild(targetSpan);
    meta.appendChild(timeSpan);
    div.appendChild(meta);

    var contentSpan = document.createElement('span');
    contentSpan.textContent = text.length > 500 ? text.substring(0, 500) + '...' : text;
    div.appendChild(contentSpan);
    div.appendChild(checkbox);

    // In select mode, clicking the message toggles selection
    div.addEventListener('click', function () {
      if (!isSelectMode) return;
      var isSelected = div.classList.toggle('selected-msg');
      checkbox.classList.toggle('checked', isSelected);
    });

    chatArea.appendChild(div);
    if (!skipSave) {
      chatArea.scrollTop = chatArea.scrollHeight;
      saveChatMessagesToExtension();
    }
  }

  // --- Group bar (always visible) ---

  function updateGroupBar() {
    var groupNames = Object.keys(historyGroups).sort(function (a, b) {
      if (a === 'Default') return -1;
      if (b === 'Default') return 1;
      return a.localeCompare(b);
    });
    if (groupNames.length === 0) groupNames = ['Default'];

    groupSelect.innerHTML = '';
    for (var g = 0; g < groupNames.length; g++) {
      var opt = document.createElement('option');
      opt.value = groupNames[g];
      var count = (historyGroups[groupNames[g]] || []).length;
      opt.textContent = groupNames[g] + ' (' + count + ')';
      if (groupNames[g] === historyActiveGroup) opt.selected = true;
      groupSelect.appendChild(opt);
    }

    groupDelBtn.style.display = historyActiveGroup !== 'Default' ? '' : 'none';
  }

  groupSelect.addEventListener('change', function () {
    vscode.postMessage({ type: 'switchGroup', group: this.value });
  });

  groupAddBtn.addEventListener('click', function () {
    vscode.postMessage({ type: 'promptCreateGroup' });
  });

  groupDelBtn.addEventListener('click', function () {
    vscode.postMessage({ type: 'promptDeleteGroup', group: historyActiveGroup });
  });

  groupResumeBtn.addEventListener('click', function () {
    vscode.postMessage({ type: 'resumeSession', group: historyActiveGroup });
  });

  // --- Select mode & delete ---

  function enterSelectMode() {
    isSelectMode = true;
    chatArea.classList.add('select-mode');
    selectBar.style.display = 'flex';
  }

  function exitSelectMode() {
    isSelectMode = false;
    chatArea.classList.remove('select-mode');
    selectBar.style.display = 'none';
    chatArea.querySelectorAll('.msg-checkbox.checked').forEach(function (cb) {
      cb.classList.remove('checked');
    });
    chatArea.querySelectorAll('.selected-msg').forEach(function (el) {
      el.classList.remove('selected-msg');
    });
  }

  selectModeBtn.addEventListener('click', function () {
    if (isSelectMode) {
      exitSelectMode();
    } else {
      enterSelectMode();
    }
  });

  clearAllBtn.addEventListener('click', function () {
    vscode.postMessage({ type: 'clearAllMessages', group: historyActiveGroup });
  });

  selectAllBtn.addEventListener('click', function () {
    chatArea.querySelectorAll('.chat-msg').forEach(function (msg) {
      msg.classList.add('selected-msg');
      var cb = msg.querySelector('.msg-checkbox');
      if (cb) cb.classList.add('checked');
    });
  });

  deleteSelectedBtn.addEventListener('click', function () {
    var indices = [];
    chatArea.querySelectorAll('.chat-msg').forEach(function (el, i) {
      if (el.classList.contains('selected-msg')) {
        indices.push(i);
      }
    });
    if (indices.length === 0) return;
    vscode.postMessage({ type: 'deleteSelectedMessages', group: historyActiveGroup, indices: indices });
  });

  cancelSelectBtn.addEventListener('click', function () {
    exitSelectMode();
  });

  // --- Target radio buttons ---

  function updateTargetUI() {
    labelClaude.classList.toggle('active', currentTarget === 'claude');
    labelCodex.classList.toggle('active', currentTarget === 'codex');
  }

  document.querySelectorAll('input[name="target"]').forEach(function (radio) {
    radio.addEventListener('change', function () {
      currentTarget = this.value;
      updateTargetUI();
    });
  });

  // --- CLI Mode toggle (sends Shift+Tab) ---

  function toggleCliMode() {
    vscode.postMessage({ type: 'toggleMode', target: currentTarget });
  }

  cliModeBtn.addEventListener('click', toggleCliMode);

  // --- Send mode ---

  sendModeSelect.addEventListener('change', function () {
    currentSendMode = this.value;
  });

  // --- Command list (populated dynamically from extension.js) ---

  // --- Send ---

  function send() {
    var text = input.value;
    if (!text.trim()) return;
    sendBtn.textContent = 'Sending...';
    sendBtn.disabled = true;
    vscode.postMessage({
      type: 'send',
      text: text,
      target: currentTarget,
      sendMode: currentSendMode,
    });
    setTimeout(function () {
      sendBtn.textContent = 'Send \u25b6';
      sendBtn.disabled = false;
    }, 3000);
  }

  // --- Slash command autocomplete ---

  function getSlashPrefix() {
    var pos = input.selectionStart;
    var text = input.value;
    var lineStart = text.lastIndexOf('\n', pos - 1) + 1;
    var lineUpToCursor = text.substring(lineStart, pos);
    var match = lineUpToCursor.match(/^(\/[a-z-]*)$/);
    return match ? match[1] : null;
  }

  function updateSlashPopup() {
    var prefix = getSlashPrefix();
    if (!prefix) {
      hideSlashPopup();
      return;
    }
    slashFiltered = allCommands.filter(function (c) {
      return c.cmd.startsWith(prefix);
    });
    if (slashFiltered.length === 0) {
      hideSlashPopup();
      return;
    }
    slashSelectedIndex = 0;
    renderSlashPopup();
    slashPopup.classList.add('show');
  }

  function renderSlashPopup() {
    slashPopup.innerHTML = slashFiltered
      .map(function (c, i) {
        var cls = 'slash-item' + (i === slashSelectedIndex ? ' selected' : '');
        var badge = c.source ? ' <span class="badge">' + escapeHtml(c.source) + '</span>' : '';
        return '<div class="' + cls + '" data-index="' + i + '">'
          + '<span class="cmd">' + escapeHtml(c.cmd) + '</span>'
          + '<span class="desc">' + escapeHtml(c.desc) + badge + '</span>'
          + '</div>';
      })
      .join('');

    slashPopup.querySelectorAll('.slash-item').forEach(function (el) {
      el.addEventListener('click', function () {
        applySlashCommand(parseInt(el.dataset.index));
      });
    });

    scrollToSelected(slashPopup);
  }

  function applySlashCommand(index) {
    var cmd = slashFiltered[index];
    if (!cmd) return;
    var pos = input.selectionStart;
    var text = input.value;
    var lineStart = text.lastIndexOf('\n', pos - 1) + 1;
    input.value = text.substring(0, lineStart) + cmd.cmd + text.substring(pos);
    var newPos = lineStart + cmd.cmd.length;
    input.selectionStart = newPos;
    input.selectionEnd = newPos;
    input.focus();
    hideSlashPopup();
  }

  function hideSlashPopup() {
    slashPopup.classList.remove('show');
    slashSelectedIndex = -1;
    slashFiltered = [];
  }

  function isSlashPopupVisible() {
    return slashPopup.classList.contains('show');
  }

  // --- File autocomplete (@) ---

  function getAtPrefix() {
    var pos = input.selectionStart;
    var text = input.value;
    // Look backwards from cursor for @ not preceded by word char
    var i = pos - 1;
    while (i >= 0 && text[i] !== '@' && text[i] !== '\n' && text[i] !== ' ') {
      i--;
    }
    if (i >= 0 && text[i] === '@') {
      // @ must be at start or preceded by space/newline
      if (i === 0 || text[i - 1] === ' ' || text[i - 1] === '\n') {
        return { start: i, query: text.substring(i + 1, pos) };
      }
    }
    return null;
  }

  function updateFilePopup() {
    var atInfo = getAtPrefix();
    if (!atInfo) {
      hideFilePopup();
      return;
    }
    // Debounce file search requests
    clearTimeout(fileDebounceTimer);
    fileDebounceTimer = setTimeout(function () {
      vscode.postMessage({ type: 'getFiles', query: atInfo.query });
    }, 200);
  }

  function renderFilePopup(files, resetIndex) {
    if (files.length === 0) {
      hideFilePopup();
      return;
    }
    fileFiltered = files;
    if (resetIndex !== false) {
      fileSelectedIndex = 0;
    }

    filePopup.innerHTML = files
      .map(function (f, i) {
        var cls = 'file-item' + (i === fileSelectedIndex ? ' selected' : '');
        return '<div class="' + cls + '" data-index="' + i + '">'
          + '<span class="fname">' + escapeHtml(f.name) + '</span>'
          + '<span class="fpath">' + escapeHtml(f.path) + '</span>'
          + '</div>';
      })
      .join('');

    filePopup.querySelectorAll('.file-item').forEach(function (el) {
      el.addEventListener('click', function () {
        applyFileCompletion(parseInt(el.dataset.index));
      });
    });

    filePopup.classList.add('show');
    scrollToSelected(filePopup);
  }

  function applyFileCompletion(index) {
    var file = fileFiltered[index];
    if (!file) return;
    var atInfo = getAtPrefix();
    if (!atInfo) return;
    var text = input.value;
    var pos = input.selectionStart;
    input.value = text.substring(0, atInfo.start) + '@' + file.path + text.substring(pos);
    var newPos = atInfo.start + 1 + file.path.length;
    input.selectionStart = newPos;
    input.selectionEnd = newPos;
    input.focus();
    hideFilePopup();
  }

  function hideFilePopup() {
    filePopup.classList.remove('show');
    fileSelectedIndex = -1;
    fileFiltered = [];
  }

  function isFilePopupVisible() {
    return filePopup.classList.contains('show');
  }

  // --- History popup ---

  function getActiveHistory() {
    return historyGroups[historyActiveGroup] || [];
  }

  function toggleHistory() {
    if (historyPopup.classList.contains('show')) {
      historyPopup.classList.remove('show');
      return;
    }
    vscode.postMessage({ type: 'getHistory' });
    renderHistory();
    historyPopup.classList.add('show');
  }

  function renderHistory() {
    var items = getActiveHistory();

    var itemsHtml = '';
    if (items.length === 0) {
      itemsHtml = '<div class="history-empty">No history in this group</div>';
    } else {
      for (var i = 0; i < items.length; i++) {
        var preview = items[i].replace(/\n/g, ' \u21b5 ').substring(0, 100);
        itemsHtml += '<div class="history-item" data-index="' + i + '">'
          + '<span class="history-text">' + escapeHtml(preview) + '</span>'
          + '<button class="history-del" data-index="' + i + '" title="Delete">\u00d7</button>'
          + '</div>';
      }
    }

    historyPopup.innerHTML = '<div class="history-items">' + itemsHtml + '</div>';

    // Event: click item to use
    historyPopup.querySelectorAll('.history-item').forEach(function (el) {
      el.querySelector('.history-text').addEventListener('click', function () {
        var idx = parseInt(el.dataset.index);
        var items = getActiveHistory();
        if (items[idx] !== undefined) {
          input.value = items[idx];
          historyPopup.classList.remove('show');
          input.focus();
        }
      });
    });

    // Event: delete item
    historyPopup.querySelectorAll('.history-del').forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        var idx = parseInt(btn.dataset.index);
        vscode.postMessage({ type: 'deleteHistoryItem', index: idx, group: historyActiveGroup });
      });
    });
  }

  function scrollToSelected(popup) {
    var selected = popup.querySelector('.selected');
    if (selected) {
      selected.scrollIntoView({ block: 'nearest' });
    }
  }

  function escapeHtml(text) {
    var div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  // --- Keyboard handling ---

  input.addEventListener('keydown', function (e) {
    // Slash popup navigation
    if (isSlashPopupVisible()) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        slashSelectedIndex = Math.min(slashSelectedIndex + 1, slashFiltered.length - 1);
        renderSlashPopup();
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        slashSelectedIndex = Math.max(slashSelectedIndex - 1, 0);
        renderSlashPopup();
        return;
      }
      if (e.key === 'Tab' || e.key === 'Enter') {
        if (!e.ctrlKey && !e.metaKey) {
          e.preventDefault();
          applySlashCommand(slashSelectedIndex);
          return;
        }
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        hideSlashPopup();
        return;
      }
    }

    // File popup navigation
    if (isFilePopupVisible()) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        fileSelectedIndex = Math.min(fileSelectedIndex + 1, fileFiltered.length - 1);
        renderFilePopup(fileFiltered, false);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        fileSelectedIndex = Math.max(fileSelectedIndex - 1, 0);
        renderFilePopup(fileFiltered, false);
        return;
      }
      if (e.key === 'Tab' || e.key === 'Enter') {
        if (!e.ctrlKey && !e.metaKey) {
          e.preventDefault();
          applyFileCompletion(fileSelectedIndex);
          return;
        }
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        hideFilePopup();
        return;
      }
    }

    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      send();
      return;
    }

    var activeHist = getActiveHistory();
    if (e.key === 'ArrowUp' && activeHist.length > 0 && (input.value === '' || historyIndex >= 0)) {
      e.preventDefault();
      if (historyIndex < activeHist.length - 1) {
        historyIndex++;
      }
      input.value = activeHist[historyIndex];
      return;
    }
    if (e.key === 'ArrowDown' && historyIndex >= 0) {
      e.preventDefault();
      historyIndex--;
      input.value = historyIndex >= 0 ? activeHist[historyIndex] : '';
      return;
    }

    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') {
      historyIndex = -1;
    }
  });

  function autoResizeInput() {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 300) + 'px';
  }

  input.addEventListener('input', function () {
    autoResizeInput();
    updateSlashPopup();
    if (!isSlashPopupVisible()) {
      updateFilePopup();
    }
  });

  sendBtn.addEventListener('click', send);

  document.addEventListener('click', function (e) {
    if (!historyPopup.contains(e.target)) {
      historyPopup.classList.remove('show');
    }
    if (!slashPopup.contains(e.target) && e.target !== input) {
      hideSlashPopup();
    }
    if (!filePopup.contains(e.target) && e.target !== input) {
      hideFilePopup();
    }
  });

  window.addEventListener('message', function (e) {
    var msg = e.data;
    switch (msg.type) {
      case 'terminals':
        // Terminal is auto-detected based on target.
        break;
      case 'history':
        var prevGroup = historyActiveGroup;
        historyGroups = msg.groups || {};
        chatMessagesPerGroup = msg.chatMessages || {};
        historyActiveGroup = msg.activeGroup || 'Default';
        updateGroupBar();
        if (historyPopup.classList.contains('show')) {
          renderHistory();
        }
        // Reload chat when group changed, on initial load, or when data refreshed
        loadChatMessages();
        break;
      case 'slashCommands':
        allCommands = (msg.items || []).slice();
        allCommands.sort(function (a, b) { return a.cmd.localeCompare(b.cmd); });
        break;
      case 'files':
        renderFilePopup(msg.items || []);
        break;
      case 'settings':
        currentSendMode = msg.sendMode || 'execute';
        currentTarget = msg.defaultTarget || 'claude';
        sendModeSelect.value = currentSendMode;
        var radio = document.querySelector('input[name="target"][value="' + currentTarget + '"]');
        if (radio) radio.checked = true;
        updateTargetUI();
        break;
      case 'sent':
        appendChatMessage(msg.text || input.value, msg.target || currentTarget);
        input.value = '';
        input.style.height = '';
        historyIndex = -1;
        hideSlashPopup();
        hideFilePopup();
        vscode.postMessage({ type: 'getHistory' });
        break;
      case 'focus':
        input.focus();
        break;
      case 'triggerSend':
        send();
        break;
      case 'triggerToggleMode':
        toggleCliMode();
        break;
      case 'chatCleared':
        exitSelectMode();
        loadChatMessages();
        break;
    }
  });
})();
