/**
 * extract_symptoms - 将对话中收集的症状信息结构化
 * 不调用外部 API，仅更新 workingMemory
 */

module.exports = {
  name: 'extract_symptoms',
  description: '将对话中收集到的症状信息结构化。在结束追问、准备综合分析之前调用此工具。',
  inputSchema: {
    type: 'object',
    properties: {
      chief_complaint: { type: 'string', description: '主诉' },
      location: { type: 'string', description: '症状部位' },
      duration: { type: 'string', description: '持续时间' },
      severity: { type: 'string', description: '严重程度' },
      accompanying: { type: 'array', items: { type: 'string' }, description: '伴随症状' },
      triggers: { type: 'string', description: '诱因' },
      relevant_history: { type: 'string', description: '相关既往病史' }
    },
    required: ['chief_complaint']
  },

  async execute(input, context) {
    if (!context || !context.workingMemory) {
      return { status: 'error', message: 'workingMemory not available' };
    }

    context.workingMemory.symptoms = {
      chiefComplaint: input.chief_complaint,
      location: input.location || '',
      duration: input.duration || '',
      severity: input.severity || '',
      accompanying: input.accompanying || [],
      triggers: input.triggers || ''
    };
    context.workingMemory.phase = 'analysis';

    return {
      status: 'structured',
      symptoms: context.workingMemory.symptoms
    };
  }
};
