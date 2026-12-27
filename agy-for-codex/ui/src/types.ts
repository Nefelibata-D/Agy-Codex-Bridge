export interface ModelOption {
  modelId: string;
  name: string;
}

export interface ModeOption {
  id: string;
  name: string;
  description?: string;
}

export interface UsageStats {
  inputTokens: number;
  outputTokens: number;
  cachedReadTokens: number;
  cachedWriteTokens: number;
  thoughtTokens: number;
  totalTokens: number;
}

export interface FileChangeRecord {
  path: string;
  added: number;
  removed: number;
}

export interface ParentBridgeMeta {
  action: 'notify_parent' | 'withdraw_question';
  message?: string;
  needReply?: boolean;
  msgId?: string;
  replied?: boolean;
  reply?: string;
  timedOut?: boolean;
  withdrawn?: boolean;
  delivered?: boolean;
}

export interface ParentMessageRecord {
  id: string;
  turn: number;
  message: string;
  needReply: boolean;
  status: 'sent' | 'waiting' | 'pending' | 'answered' | 'withdrawn';
  reply: string | null;
  createdAt: number;
  answeredAt: number | null;
  withdrawnAt: number | null;
}

export interface ToolRecord {
  id: string;
  title: string;
  kind?: string;
  status: string;
  input?: string;
  output?: string;
  parentBridge?: ParentBridgeMeta;
  fileChanges?: FileChangeRecord[];
  startedAt?: number;
  updatedAt?: number;
}

export interface TimelineBlock {
  id: string;
  type: 'thought' | 'text' | 'tool';
  text?: string;
  toolId?: string;
  startedAt?: number;
  updatedAt?: number;
}

export interface TurnRecord {
  index: number;
  prompt: string;
  thought: string;
  output: string;
  blocks: TimelineBlock[];
  tools: ToolRecord[];
  touchedFiles?: FileChangeRecord[];
  permissions: Array<{ title: string; decision: string; resolvedBy?: string; ts: number }>;
  usage: UsageStats | null;
  startedAt: number;
  finishedAt: number | null;
}

export interface PendingPermissionOption {
  optionId: string;
  kind: string;
  name: string;
}

export interface PendingPermission {
  id: string;
  title: string;
  kind: string;
  target: string;
  options: PendingPermissionOption[];
  createdAt: number;
}

export interface TaskRecord {
  id: string;
  sessionId: string;
  title: string;
  prompt: string;
  cwd: string;
  additionalDirectories: string[];
  model: string;
  mode: string;
  thoughtLevel: string;
  source: string;
  parentConversationId?: string | null;
  parentConversationTitle?: string;
  mcpWaiting?: number;
  interventionCount?: number;
  lastIntervention?: string;
  pendingPermission?: PendingPermission | null;
  pendingQuestion?: ParentMessageRecord | null;
  parentMessages?: ParentMessageRecord[];
  status: 'running' | 'completed' | 'cancelled' | 'failed';
  startedAt: number;
  updatedAt: number;
  finishedAt: number | null;
  output: string;
  thought: string;
  lastSummary: string;
  contextUsed: number;
  contextSize: number;
  usage: UsageStats;
  plan: Array<{ content: string; status: string }>;
  timeline: TurnRecord[];
  logs: Array<{ ts: number; dir: string; text: string }>;
  error: string | null;
  turns: number;
}

export interface UpdateState {
  currentVersion: string;
  latestVersion: string | null;
  status: 'idle' | 'checking' | 'available' | 'downloading' | 'installing' | 'updated' | 'error';
  repoUrl?: string;
  autoCheck?: boolean;
  releaseUrl?: string;
  downloadUrl?: string;
  notes?: string;
  progress: number;
  error: string | null;
  checkedAt?: number | null;
  simulated?: boolean;
}

export interface Snapshot {
  agentInfo: { name: string; version: string } | null;
  availableModels: ModelOption[];
  availableModes: ModeOption[];
  currentModelId: string | null;
  currentModeId: string;
  defaultCwd: string;
  projects: string[];
  activeConversation?: { id: string | null; title: string; cwd?: string; project?: string };
  updateState?: UpdateState;
  tasks: TaskRecord[];
}
