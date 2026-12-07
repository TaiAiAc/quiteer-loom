import type { WorkspaceSourceKind } from '../composables/useShadowBridge';

interface SourcePage {
  id: string;
  label: string;
  icon: string;
  description: string;
  kinds: readonly WorkspaceSourceKind[];
}

export const sourcePages: readonly SourcePage[] = [
  { id: 'sources-feishu', label: '飞书', icon: 'lucide:table-2', description: '飞书账号、任务、工作区表格与知识库文档', kinds: ['feishu-table'] },
  { id: 'sources-lanhu', label: '蓝湖', icon: 'lucide:layers', description: '查看原型快照，按需拉取最新资料', kinds: ['lanhu'] },
  { id: 'sources-api', label: '接口文档', icon: 'lucide:book-open', description: '登记接口文档，管理试读与登录', kinds: ['api-doc'] },
  { id: 'sources-other', label: '其他', icon: 'lucide:link', description: '自定义场景、MasterGo 与其他项目链接', kinds: ['scenario', 'mastergo', 'custom'] },
];
export type { SourcePage };
