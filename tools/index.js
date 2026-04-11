const { toolRegistry } = require('./registry');

// Auto-register all tools
const tools = [
  require('./search-department'),
  require('./query-medicine'),
  require('./query-medical-info'),
  require('./search-nearby-hospital'),
  require('./extract-symptoms')
];

for (const tool of tools) {
  toolRegistry.register(tool);
}

module.exports = { toolRegistry };
