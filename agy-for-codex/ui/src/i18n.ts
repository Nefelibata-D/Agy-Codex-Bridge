import { useEffect, useState } from 'react';

export type Locale = 'zh' | 'en';

const STORAGE_KEY = 'agy-codex-lang';

export function detectLocale(): Locale {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'zh' || saved === 'en') return saved;
  } catch {}
  const docLang = (document.documentElement.lang || '').toLowerCase();
  if (docLang.startsWith('zh')) return 'zh';
  if (docLang.startsWith('en')) return 'en';
  const navLang = (navigator.language || '').toLowerCase();
  return navLang.startsWith('zh') ? 'zh' : 'en';
}

export function setSavedLocale(locale: Locale) {
  try {
    localStorage.setItem(STORAGE_KEY, locale);
  } catch {}
  window.dispatchEvent(new CustomEvent('agy-locale-change', { detail: locale }));
}

export function useLocale(): [Locale, (next: Locale) => void] {
  const [locale, setLocale] = useState<Locale>(() => detectLocale());
  useEffect(() => {
    const onChange = (e: Event) => {
      const next = (e as CustomEvent<Locale>).detail;
      if (next === 'zh' || next === 'en') setLocale(next);
    };
    window.addEventListener('agy-locale-change', onChange);
    return () => window.removeEventListener('agy-locale-change', onChange);
  }, []);
  const update = (next: Locale) => {
    setLocale(next);
    setSavedLocale(next);
  };
  return [locale, update];
}

export const STRINGS = {
  zh: {
    subagents: '子智能体',
    geminiSubagent: 'Gemini 子智能体',
    history: '历史会话',
    acpLogs: 'ACP 日志',
    currentChat: '当前对话',
    all: '全部',
    backToList: '返回子智能体列表',
    back: '返回',
    clearAll: '清空全部',
    clearAllTitle: '清空全部会话并级联删除 CLI 落盘文件',
    newChat: '新建会话',
    closePanel: '关闭面板',
    switchLang: '切换语言 (中文 / English)',
    effortLow: '轻度',
    effortMedium: '中度',
    effortHigh: '高',
    effortXHigh: '极高',
    defaultDir: '默认目录',
    justNow: '刚刚',
    minsAgo: (n: number) => `${n}分钟前`,
    hoursAgo: (n: number) => `${n}小时前`,
    daysAgo: (n: number) => `${n}天前`,
    expandAll: '展开全部',
    collapse: '收起',
    running: '运行中',
    completed: '已完成',
    failed: '出错',
    cancelled: '已取消',
    turns: (n: number) => `${n} 轮`,
    steps: (n: number) => `${n} 步`,
    elapsed: (d: string) => `用时 ${d}`,
    gptWaiting: 'GPT 等待中',
    steeredCount: (n: number) => `已插话 ${n} 次`,
    thinkingDur: (d: string) => `思考中… ${d}`,
    workedFor: (d: string) => `已执行 ${d}`,
    stepsLabel: '执行过程',
    runningTools: (n: number) => `正在运行 ${n} 项工具`,
    ranTools: (n: number) => `已运行 ${n} 项工具`,
    failedTools: (n: number) => `${n} 项失败`,
    copy: '复制',
    timerRunning: '定时器运行中',
    remainingOf: (rem: string, total: string) => `剩余 ${rem} / ${total}`,
    remainingShort: (rem: string) => `剩余 ${rem}`,
    bgTasksRunning: (n: number) => `${n} 个后台任务运行中`,
    bgTasks: '后台任务',
    bgTaskOutput: '后台任务输出',
    backToTasks: '返回任务列表',
    copyCmd: '复制命令',
    bgNoOutput: '运行中，暂无输出…',
    bgLabel: '后台',
    permRunCmd: '允许运行此命令？',
    permEditFile: '允许修改此文件？',
    permAction: '允许执行此操作？',
    permAllowOnce: '是，本次允许',
    permAllowAlways: '是，本会话总是允许',
    permDenyOnce: '否，拒绝本次',
    permDenyAlways: '否，始终拒绝',
    skip: '跳过',
    submit: '确认',
    emptyCurrentTitle: '当前对话暂无子智能体',
    emptyAllTitle: '暂无子智能体运行记录',
    emptyDesc: '在左侧对话中委派 Gemini 子智能体任务后，进度、思考过程与工具调用将在此实时展示。',
    viewAll: (n: number) => `查看全部 (${n})`,
    emptyHistoryTitle: '暂无历史会话',
    emptyHistoryDesc: '由 Codex 拉起或本地 CLI 产生的会话都会自动归类显示在这里。',
    fromCodex: 'Codex 拉起',
    otherSessions: '其他外部会话',
    clearExternal: '清空外部',
    clearExternalTitle: '批量删除所有非 Codex 拉起的外部会话',
    deleteSession: '删除会话',
    emptyLogsTitle: '暂无 ACP 通信日志',
    emptyLogsActive: '当前子智能体暂无新的底层协议事件记录。',
    emptyLogsIdle: '打开或运行一个子智能体后，这里会展示与 agy acp 的原始通信日志。',
    waitingGemini: '正在等待 Gemini 响应…',
    placeholderRunning: '运行中可输入插话指令（自动中止当前轮并同会话纠偏）…',
    placeholderIdle: '向子智能体发消息…',
    steer: '插话',
    steerTitle: '中止当前轮并在同一会话立即纠偏',
    stop: '停止',
    send: '发送',
    contextTitle: '上下文',
    contextTooltip: '上下文与 Token 明细',
    usedPct: (p: string) => `${p}% 已用`,
    usedContext: '已用上下文',
    freeSpace: '剩余空间',
    outputTokens: '输出 Token',
    thoughtTokens: '思考 Token',
    totalTokens: '累计总计',
    cachedContext: '缓存命中',
    newInput: '新输入',
    updateAvailable: (v: string) => `发现新版本 v${v}`,
    updateDownloading: (v: string, pct: number) => `正在下载 v${v} (${pct}%)…`,
    updateInstalling: (v: string) => `正在安装 v${v}…`,
    updateDone: (v: string) => `已更新至 v${v}，正在重载…`,
    updateFailed: '更新失败',
    updateNow: '立即更新',
    releaseNotes: '更新日志',
    fileNotSupported: '当前暂不支持直接访问本地文件',
    retry: '重试',
    dismiss: '稍后'
  },
  en: {
    subagents: 'Subagents',
    geminiSubagent: 'Gemini Subagent',
    history: 'History',
    acpLogs: 'ACP Logs',
    currentChat: 'Current chat',
    all: 'All',
    backToList: 'Back to subagents',
    back: 'Back',
    clearAll: 'Clear all',
    clearAllTitle: 'Clear all sessions and cascade-delete CLI files',
    newChat: 'New session',
    closePanel: 'Close panel',
    switchLang: 'Switch language (中文 / English)',
    effortLow: 'Low',
    effortMedium: 'Medium',
    effortHigh: 'High',
    effortXHigh: 'XHigh',
    defaultDir: 'Default dir',
    justNow: 'just now',
    minsAgo: (n: number) => `${n}m ago`,
    hoursAgo: (n: number) => `${n}h ago`,
    daysAgo: (n: number) => `${n}d ago`,
    expandAll: 'Show more',
    collapse: 'Show less',
    running: 'Running',
    completed: 'Done',
    failed: 'Failed',
    cancelled: 'Cancelled',
    turns: (n: number) => `${n} ${n === 1 ? 'turn' : 'turns'}`,
    steps: (n: number) => `${n} ${n === 1 ? 'step' : 'steps'}`,
    elapsed: (d: string) => `${d}`,
    gptWaiting: 'GPT waiting',
    steeredCount: (n: number) => `Steered ${n}×`,
    thinkingDur: (d: string) => `Thinking… ${d}`,
    workedFor: (d: string) => `Worked for ${d}`,
    stepsLabel: 'Steps',
    runningTools: (n: number) => `Running ${n} ${n === 1 ? 'tool' : 'tools'}`,
    ranTools: (n: number) => `Ran ${n} ${n === 1 ? 'tool' : 'tools'}`,
    failedTools: (n: number) => `${n} failed`,
    copy: 'Copy',
    timerRunning: 'Timer running',
    remainingOf: (rem: string, total: string) => `${rem} left / ${total}`,
    remainingShort: (rem: string) => `${rem} left`,
    bgTasksRunning: (n: number) => `${n} background ${n === 1 ? 'task' : 'tasks'} running`,
    bgTasks: 'Background Tasks',
    bgTaskOutput: 'Background Task Output',
    backToTasks: 'Back to tasks',
    copyCmd: 'Copy command',
    bgNoOutput: 'Running, no output yet…',
    bgLabel: 'Background',
    permRunCmd: 'Allow running this command?',
    permEditFile: 'Allow modifying this file?',
    permAction: 'Allow this action?',
    permAllowOnce: 'Yes, allow this time',
    permAllowAlways: 'Yes, always allow in this conversation',
    permDenyOnce: 'No, deny this time',
    permDenyAlways: 'No, always deny',
    skip: 'Skip',
    submit: 'Submit',
    emptyCurrentTitle: 'No subagents in this chat',
    emptyAllTitle: 'No subagent runs yet',
    emptyDesc: 'Delegate a task to Gemini from Codex and live progress, reasoning, and tool calls will appear here.',
    viewAll: (n: number) => `View all (${n})`,
    emptyHistoryTitle: 'No session history',
    emptyHistoryDesc: 'Sessions started from Codex or local CLI will appear here grouped by origin.',
    fromCodex: 'From Codex',
    otherSessions: 'Other external sessions',
    clearExternal: 'Clear external',
    clearExternalTitle: 'Delete all external sessions not started by Codex',
    deleteSession: 'Delete session',
    emptyLogsTitle: 'No ACP protocol logs',
    emptyLogsActive: 'No protocol events recorded for this subagent yet.',
    emptyLogsIdle: 'Open or run a subagent to inspect raw agy acp protocol logs here.',
    waitingGemini: 'Waiting for Gemini…',
    placeholderRunning: 'Type to steer mid-flight (cancels current turn & continues)…',
    placeholderIdle: 'Message subagent…',
    steer: 'Steer',
    steerTitle: 'Interrupt current turn and steer in the same session',
    stop: 'Stop',
    send: 'Send',
    contextTitle: 'Context',
    contextTooltip: 'Context & Token breakdown',
    usedPct: (p: string) => `${p}% used`,
    usedContext: 'Used context',
    freeSpace: 'Free space',
    outputTokens: 'Output tokens',
    thoughtTokens: 'Thought tokens',
    totalTokens: 'Total tokens',
    cachedContext: 'Cached context',
    newInput: 'New input',
    updateAvailable: (v: string) => `Update v${v} available`,
    updateDownloading: (v: string, pct: number) => `Downloading v${v} (${pct}%)…`,
    updateInstalling: (v: string) => `Installing v${v}…`,
    updateDone: (v: string) => `Updated to v${v}, reloading…`,
    updateFailed: 'Update failed',
    updateNow: 'Update',
    releaseNotes: 'Release notes',
    fileNotSupported: 'Direct local file access is not supported yet',
    retry: 'Retry',
    dismiss: 'Dismiss'
  }
} as const;

export type Dict = (typeof STRINGS)[Locale];
