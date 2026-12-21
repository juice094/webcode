// 跨仓协议契约镜像（方案 B：契约单文件 + 指纹守卫）。
//
// 背景（gray-workspace plans/cross-repo-protocol-single-source-2026-12-09.md）：
// webcode 网关与 dsh 插件是两份实现靠端口单例 + 协议通信，此前契约靠
// eventStore.js 头部注释等人读注释维持，无机制强制。本文件把跨边界常量收编为
// 一份可导入清单，成为 dsh 侧散落字面量的唯一真源；test/protocol-gate.mjs
// 逐值比对 webcode 真源与本文件，并 sha256 指纹溯源，漂移即红。
//
// 真源仍在 webcode 仓（本文件不反向约束其构建）：
//   - gateway-vscode/src/gateway/eventStream.ts   事件信封/schema/接收端上限
//   - gateway-vscode/src/gateway/eventWiring.ts   事件类型全集
//   - gateway-vscode/src/gateway/pairingRoutes.ts /v1/ping 载荷
//   - gateway-vscode/src/host/dshHost.ts          配对桥默认参数
//   - shared/src/bridgeProtocol.json              桥协议版本
//   - shared/src/branding.json                    产品名
//
// 改 webcode 任一对齐值 → 本文件与 sha256 同步更新 → 闸绿。禁止只改一边。
// 本文件零运行时依赖，纯 Node ESM；第一版不被生产代码 import（先立闸再接线）。

/** 本契约清单自身的版本：语义变化（增删字段/改含义）时 +1。 */
export const PROTOCOL_CONTRACT_VERSION = 4

/** 事件批与事件信封的 schema 版本（webcode EVENT_SCHEMA_VERSION；批体 { v, events }）。 */
export const EVENT_SCHEMA_VERSION = 1
/** 网关作用域命名空间：无会话事件的 sessionRef（两侧同名常量）。 */
export const GATEWAY_EVENT_SCOPE = '-'
/** 单批事件上限（webcode SINK_MAX_BATCH_EVENTS；eventStore/pairingBridge 对齐值）。 */
export const MAX_BATCH_EVENTS = 512
/** 事件批请求体上限，字节（webcode SINK_MAX_BODY_BYTES = 4 * 1024 * 1024）。 */
export const MAX_EVENTS_BODY_BYTES = 4 * 1024 * 1024
/** 配对询问人机等待上限，毫秒（webcode PAIRING_BRIDGE_DEFAULTS.timeoutMs；两侧取小生效）。 */
export const PAIRING_BRIDGE_TIMEOUT_MS = 120_000
/** 配对桥应答体上限，字节（webcode PAIRING_BRIDGE_DEFAULTS.maxResponseBytes）。 */
export const PAIRING_MAX_RESPONSE_BYTES = 4096
/** 事件写入令牌长度上限（dsh 侧校验；令牌为 16 字节 hex，留余量）。 */
export const MAX_EVENT_TOKEN_LENGTH = 256
/** 事件写入令牌请求头（两侧字面量必须逐字符一致）。 */
export const EVENT_TOKEN_HEADER = 'x-webcode-event-token'
/** 宿主能力桥令牌请求头（webcode DshCapabilityHost 与 dsh hostBridge 共用）。 */
export const HOST_TOKEN_HEADER = 'x-webcode-host-token'
/** 宿主能力桥请求体上限，字节（webcode DSH_CAPABILITY_HOST_DEFAULTS.maxBodyBytes）。 */
export const HOST_MAX_BODY_BYTES = 256 * 1024
/** 宿主能力桥单次调用超时，毫秒（webcode DSH_CAPABILITY_HOST_DEFAULTS.timeoutMs）。 */
export const HOST_TIMEOUT_MS = 30_000

/** 配对确认端点（网关侧 WEBCODE_PAIRING_BRIDGE 指向 <base>/v1/pairing/confirm）。 */
export const CONFIRM_PATH = '/v1/pairing/confirm'
/** S4 事件批端点（网关侧 WEBCODE_EVENT_SINK 指向 <base>/v1/events）。 */
export const EVENTS_PATH = '/v1/events'
/** 宿主上下文端点（网关侧 WEBCODE_HOST_BRIDGE_URL 同源，POST <base>/v1/host/context）。 */
export const HOST_CONTEXT_PATH = '/v1/host/context'
/** 宿主工具清单端点（POST <base>/v1/host/tools）。 */
export const HOST_TOOLS_PATH = '/v1/host/tools'
/** 宿主工具执行端点（POST <base>/v1/host/execute）。 */
export const HOST_EXECUTE_PATH = '/v1/host/execute'
/** 健康探测端点（manager.js probeGateway 唯一探测面）。 */
export const PING_PATH = '/v1/ping'
/** ping 载荷 schema 版本（webcode PING_SCHEMA_VERSION）。 */
export const PING_SCHEMA_VERSION = 1
/** ping 载荷产品名（shared branding.json productName；manager.js 据此判定可 adopt）。 */
export const PING_PRODUCT_NAME = 'webcode'
/** 桥协议版本（shared bridgeProtocol.json version；两侧等值匹配）。 */
export const BRIDGE_PROTOCOL_VERSION = 2

/** 工作区 ID 哈希算法（webcode bridgeRoute.ts createWorkspaceId）。 */
export const WORKSPACE_ID_HASH = 'md5'
/** 工作区 ID 取哈希的十六进制字符数（webcode substring(0, 16)）。 */
export const WORKSPACE_ID_HEX_CHARS = 16
/** 无工作区根时的 workspaceId（webcode 'global'）。 */
export const WORKSPACE_ID_EMPTY = 'global'

/** 事件规范键（eventStore.js 设计注释；seq 由网关发射器单点分配，插件不重编号）。 */
export const CANONICAL_KEY_FIELDS = Object.freeze(['gatewayInstanceId', 'workspaceId', 'sessionRef', 'seq'])
/** 事件信封必填字段（eventStream.ts GatewayEventEnvelope，声明序）。 */
export const ENVELOPE_REQUIRED_FIELDS = Object.freeze(['v', 'gatewayInstanceId', 'workspaceId', 'sessionRef', 'seq', 'type', 'timeMs'])
/** 事件信封可选字段。 */
export const ENVELOPE_OPTIONAL_FIELDS = Object.freeze(['data'])
/** 事件类型全集（eventWiring.ts 实际 emit，字典序）。 */
export const EVENT_TYPES = Object.freeze([
  'gateway/started',
  'gateway/stopped',
  'pairing/requested',
  'pairing/resolved',
  'session/activated',
  'session/revoked',
  'tool/call',
  'tool/result',
])
/** 事件族（类型前缀，eventStore.js 设计注释的「事件族」口径）。 */
export const EVENT_TYPE_FAMILIES = Object.freeze(['tool', 'pairing', 'session', 'gateway'])
/** /v1/ping 载荷字段全集（pairingRoutes.ts res.json 键，声明序；第 9 项 workspaces 为 DSH 会话工作区选项或兼容的 basename 根摘要，第 10 项 agentPresets 为可选角色列表）。 */
export const PING_FIELDS = Object.freeze(['schema', 'product', 'bridgeProtocolVersion', 'workspaceName', 'workspaceId', 'port', 'sessionActive', 'sessionCount', 'workspaces', 'agentPresets'])

/** 契约对齐所依据的 webcode 源文件（相对 webcode 仓根）。 */
export const WEBCODE_SOURCES = Object.freeze({
  eventStream: 'gateway-vscode/src/gateway/eventStream.ts',
  eventWiring: 'gateway-vscode/src/gateway/eventWiring.ts',
  pairingRoutes: 'gateway-vscode/src/gateway/pairingRoutes.ts',
  pairingWorkspace: 'gateway-vscode/src/gateway/pairingWorkspace.ts',
  dshHost: 'gateway-vscode/src/host/dshHost.ts',
  capabilityHost: 'gateway-vscode/src/host/capabilityHost.ts',
  bridgeProtocol: 'shared/src/bridgeProtocol.json',
  branding: 'shared/src/branding.json',
  bridgeRoute: 'gateway-vscode/src/gateway/bridgeRoute.ts',
})

/** 上述源文件在本契约版本下的 sha256（utf8 内容指纹；变更即红，确认后随契约同步更新）。 */
export const WEBCODE_SOURCE_SHA256 = Object.freeze({
  eventStream: '10fbce1f42e81612d3f30d970cf82c6b9b60149c3192db68fbb562aa949ba4c9',
  eventWiring: 'd9c6ee50e9ae7b9fa097b37426c8d6d3c4d929d9ea459bd999cc3414b838c0c9',
  pairingRoutes: '342bb5d623576adc6aabba5c95a97dfc8aea875e432941814fbcfe63cb05fb27',
  pairingWorkspace: 'd880693b7e0eb83ff2bad1912c2edb831e67a7bf1ecd724c0aa285bd8f4549a3',
  dshHost: '3fab612caa5af5a28e53c6c450f5bbaad91ce60bd22eb7948ad4565a077149b4',
  capabilityHost: '4d91bcd12237f115dda46e15da72be3d17ffb1ad362ba9a704ba6645875979d9',
  bridgeProtocol: '0cea10943e4c01d7789b36fec7c6a1af3eb9861803bfe612adb2f9e260bd23e0',
  branding: '6aa5ed3e951b0101facb7606977576ee0554692313ec85ad2d1203af01798e0e',
  bridgeRoute: '0b3715b042c1cc77ae23e5211ee7c3f38cac457ad00e69ac681b4a2ad56cb194',
})
