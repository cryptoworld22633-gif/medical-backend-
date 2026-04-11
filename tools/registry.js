const fs = require('fs');
const path = require('path');

class ToolRegistry {
  constructor() {
    this.tools = new Map();
  }

  register(tool) {
    if (this.tools.has(tool.name)) {
      throw new Error(`Tool "${tool.name}" is already registered`);
    }
    this.tools.set(tool.name, tool);
  }

  getToolDefinitions() {
    return Array.from(this.tools.values()).map(t => ({
      name: t.name,
      description: t.description,
      input_schema: t.inputSchema
    }));
  }

  getTool(name) {
    return this.tools.get(name);
  }

  async execute(name, input, context) {
    const tool = this.tools.get(name);
    if (!tool) {
      return JSON.stringify({ error: `Unknown tool: ${name}` });
    }
    try {
      const result = await tool.execute(input, context);
      return typeof result === 'string' ? result : JSON.stringify(result);
    } catch (err) {
      return JSON.stringify({ error: err.message, tool: name });
    }
  }

  hasTool(name) {
    return this.tools.has(name);
  }
}

// Singleton
const toolRegistry = new ToolRegistry();

module.exports = { ToolRegistry, toolRegistry };
