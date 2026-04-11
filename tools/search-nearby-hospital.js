/**
 * search_nearby_hospital - 搜索附近医院（使用高德 REST API）
 * 需要前端提供 GPS 坐标（requiresClientData: true）
 */

const AMAP_WEB_KEY = process.env.AMAP_WEB_API_KEY || 'cf14cba96b028f025d7514e3a12663f6';

module.exports = {
  name: 'search_nearby_hospital',
  description: '搜索用户附近医院。需要用户授权地理位置。当用户需要就医时调用此工具。',
  inputSchema: {
    type: 'object',
    properties: {
      department: { type: 'string', description: '目标科室（可选）' }
    }
  },
  requiresClientData: true,

  async execute(input, context) {
    const department = input.department || '综合';
    const coords = context.clientData; // { lng, lat }

    if (!coords || !coords.lng || !coords.lat) {
      return {
        success: false,
        error: '无法获取用户位置信息',
        suggestion: '请确保已授权位置权限，或手动输入所在城市。'
      };
    }

    try {
      // 高德 REST API 周边搜索
      const url = `https://restapi.amap.com/v3/place/around?key=${AMAP_WEB_KEY}&location=${coords.lng},${coords.lat}&types=090100&radius=50000&sortrule=distance&offset=10&output=JSON`;
      const resp = await fetch(url);
      const data = await resp.json();

      if (data.status === '1' && data.pois && data.pois.length > 0) {
        const hospitals = data.pois.map((p, i) => ({
          rank: i + 1,
          name: p.name,
          address: p.address || `${p.pname || ''}${p.cityname || ''}${p.adname || ''}`,
          distance: p.distance ? (parseInt(p.distance) >= 1000 ? (parseInt(p.distance) / 1000).toFixed(1) + 'km' : parseInt(p.distance) + 'm') : '未知',
          phone: p.tel || '',
          location: p.location ? p.location.split(',').map(Number) : null
        }));

        // 同时获取城市名
        const geoUrl = `https://restapi.amap.com/v3/geocode/regeo?key=${AMAP_WEB_KEY}&location=${coords.lng},${coords.lat}&extensions=base`;
        let city = '';
        try {
          const geoResp = await fetch(geoUrl);
          const geoData = await geoResp.json();
          city = geoData.regeocode?.addressComponent?.city || '';
        } catch {}

        return {
          success: true,
          count: hospitals.length,
          department,
          hospitals,
          userLocation: { lng: coords.lng, lat: coords.lat },
          city,
          map_link: `https://uri.amap.com/search?keyword=医院&city=${encodeURIComponent(city || '全国')}`
        };
      }

      // 降级方案
      const geoUrl = `https://restapi.amap.com/v3/geocode/regeo?key=${AMAP_WEB_KEY}&location=${coords.lng},${coords.lat}&extensions=base`;
      let fallbackCity = '北京';
      try {
        const geoResp = await fetch(geoUrl);
        const geoData = await geoResp.json();
        fallbackCity = geoData.regeocode?.addressComponent?.city || '北京';
      } catch {}

      return {
        success: false,
        message: '未找到附近医院信息。',
        fallback: {
          map_link: `https://uri.amap.com/search?keyword=医院&city=${encodeURIComponent(fallbackCity)}`
        }
      };
    } catch (err) {
      return {
        success: false,
        error: err.message
      };
    }
  }
};
