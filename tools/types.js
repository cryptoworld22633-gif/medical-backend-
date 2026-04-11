/**
 * ToolDefinition 接口说明
 *
 * 每个 tool 是一个普通对象，包含以下字段：
 *
 * interface ToolDefinition {
 *   name: string;              // 工具名称（唯一标识）
 *   description: string;       // Claude 读此描述决定何时使用
 *   inputSchema: object;       // JSON Schema，直接传给 Anthropic API
 *   execute: (input, context) => Promise<any>;  // 执行函数
 *   requiresClientData?: boolean;  // 是否需要前端提供数据（仅 search_nearby_hospital）
 * }
 *
 * interface ToolContext {
 *   sessionId: string;
 *   workingMemory: WorkingMemory;
 *   clientData?: any;          // 前端传来的数据（如 GPS 坐标）
 * }
 */
