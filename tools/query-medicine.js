/**
 * query_medicine - 查询药品详细信息（本地 DB + Wikipedia）
 */

const MEDICINE_DB = {
  '布洛芬': { category: '解热镇痛药', usage: '用于缓解轻至中度疼痛（头痛、关节痛、偏头痛、牙痛、肌肉痛、神经痛、痛经）及普通感冒或流行性感冒引起的发热', dosage: '口服，成人一次1片（0.2g），若症状不缓解，间隔4-6小时重复用药一次，24小时不超过4次', side_effects: '可能引起胃肠道不适、恶心、头晕，长期使用可能损伤肾功能', contraindications: '活动性消化性溃疡、严重肝肾功能不全、孕妇及哺乳期妇女禁用。对阿司匹林过敏者慎用', otc: true },
  '对乙酰氨基酚': { category: '解热镇痛药', usage: '用于普通感冒或流行性感冒引起的发热，也用于缓解轻至中度疼痛', dosage: '口服，成人一次1片（0.5g），若持续发热或疼痛，间隔4-6小时重复用药一次，24小时不超过4次', side_effects: '正常剂量下不良反应较少，过量可能引起肝损伤', contraindications: '严重肝肾功能不全者禁用', otc: true },
  '阿莫西林': { category: '抗生素', usage: '用于敏感菌所致的呼吸道感染、泌尿生殖道感染、皮肤软组织感染等', dosage: '口服，成人一次0.5g，每6-8小时1次，一日剂量不超过4g', side_effects: '可能引起恶心、呕吐、腹泻、皮疹等过敏反应', contraindications: '青霉素过敏者禁用。传染性单核细胞增多症患者禁用', otc: false },
  '头孢克洛': { category: '抗生素', usage: '用于敏感菌引起的呼吸道感染、中耳炎、尿路感染和皮肤软组织感染', dosage: '口服，成人一次0.25g，一日3次', side_effects: '可能引起腹泻、恶心、呕吐、皮疹', contraindications: '对头孢类抗生素过敏者禁用', otc: false },
  '奥美拉唑': { category: '质子泵抑制剂', usage: '用于胃溃疡、十二指肠溃疡、胃食管反流病、应激性溃疡', dosage: '口服，成人一次20mg（1粒），一日1-2次，早晨或早晚服用', side_effects: '可能引起头痛、腹泻、恶心、腹痛', contraindications: '对本品过敏者禁用，严重肾功能不全者慎用', otc: false },
  '氯雷他定': { category: '抗过敏药', usage: '用于缓解过敏性鼻炎、荨麻疹等过敏症状', dosage: '口服，成人一次10mg（1片），一日1次', side_effects: '偶见乏力、头痛、口干、胃肠道不适', contraindications: '对本品过敏者禁用', otc: true },
  '蒙脱石散': { category: '止泻药', usage: '用于成人及儿童急慢性腹泻，以及食道、胃、十二指肠相关疾病的辅助治疗', dosage: '口服，成人一次1袋（3g），一日3次', side_effects: '偶见便秘', contraindications: '对本品过敏者禁用', otc: true },
  '复方感冒灵': { category: '感冒药', usage: '用于感冒引起的头痛、发热、鼻塞、流涕、咽痛等', dosage: '口服，一次4片，一日3次', side_effects: '可能引起嗜睡、口干，含对乙酰氨基酚避免与其他感冒药同服', contraindications: '严重肝肾功能不全者禁用，服药期间禁止饮酒', otc: true },
  '盐酸二甲双胍': { category: '降糖药', usage: '用于2型糖尿病患者，特别是肥胖的2型糖尿病患者', dosage: '口服，起始剂量一次0.25g，一日2-3次，根据血糖调整', side_effects: '可能引起胃肠道不适、腹泻、恶心，长期使用注意维生素B12缺乏', contraindications: '1型糖尿病、糖尿病酮症酸中毒、严重感染、肾功能不全者禁用', otc: false },
  '硝苯地平控释片': { category: '降压药', usage: '用于高血压、心绞痛', dosage: '口服，一次30mg，一日1次', side_effects: '可能引起头痛、面部潮红、踝部水肿、心悸', contraindications: '心源性休克、严重主动脉瓣狭窄、不稳定型心绞痛、急性心肌梗死禁用', otc: false }
};

async function fetchWikipediaSummary(term) {
  const candidates = [
    `https://zh.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(term)}`,
    `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(term)}`
  ];
  for (const url of candidates) {
    try {
      const resp = await fetch(url, { headers: { 'Accept': 'application/json' } });
      if (!resp.ok) continue;
      const data = await resp.json();
      if (data.extract) {
        return {
          title: data.title || term,
          summary: data.extract,
          url: data.content_urls?.desktop?.page || data.content_urls?.mobile?.page || '',
          source: 'Wikipedia'
        };
      }
    } catch {}
  }
  return null;
}

module.exports = {
  name: 'query_medicine',
  description: '查询药品详细信息，包括用途、剂量、副作用、禁忌等。先查本地药品知识库，不足时结合 Wikipedia 在线资料补充。注意：只查询信息，不要开处方。',
  inputSchema: {
    type: 'object',
    properties: {
      medicine_name: { type: 'string', description: '药品名称' },
      symptom: { type: 'string', description: '相关症状（可选）' },
      patient_allergy: { type: 'string', description: '患者过敏史（可选）' }
    },
    required: ['medicine_name']
  },

  async execute(input) {
    const name = (input.medicine_name || '').replace(/[片粒胶囊丸袋支]$/, '');
    const drug = MEDICINE_DB[name];
    const wiki = await fetchWikipediaSummary(input.medicine_name || name);

    if (!drug && !wiki) {
      return {
        found: false,
        message: `未查询到"${input.medicine_name}"的在线资料。`,
        suggestion: '建议到正规医院或药店咨询医生/药师，不要自行长期用药。',
        source: 'online'
      };
    }

    const result = {
      found: true,
      medicine: input.medicine_name || name,
      category: drug?.category || '药品信息',
      usage: drug?.usage || (wiki?.summary ? `在线资料摘要：${wiki.summary}` : '请遵医嘱使用'),
      dosage: drug?.dosage || '在线资料未提供明确剂量，请严格遵医嘱或查看药品说明书。',
      side_effects: drug?.side_effects || '在线资料未提供完整常见副作用，请阅读药品说明书。',
      contraindications: drug?.contraindications || '在线资料未提供完整禁忌信息，请阅读药品说明书并咨询医生。',
      is_otc: typeof drug?.otc === 'boolean' ? drug.otc : false,
      otc_label: typeof drug?.otc === 'boolean' ? (drug.otc ? '非处方药（OTC）' : '处方药（需医生处方）') : '需结合说明书判断',
      external_summary: wiki?.summary || '',
      external_url: wiki?.url || '',
      source: wiki ? 'Wikipedia + AI本地知识补充' : 'AI本地知识库'
    };

    // 检查过敏禁忌
    if (input.patient_allergy && drug?.contraindications) {
      const allergy = input.patient_allergy.toLowerCase();
      if (drug.contraindications.toLowerCase().includes(allergy) ||
          (allergy.includes('青霉素') && name === '阿莫西林') ||
          (allergy.includes('头孢') && name === '头孢克洛')) {
        result.allergy_warning = `⚠️ 警告：患者有"${input.patient_allergy}"过敏史，该药品可能存在禁忌，请确认后使用！`;
      }
    }

    return result;
  }
};
