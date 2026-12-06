import { normalizeDomain, truncate, uniqueBy } from '../util/ids.js';

const BLOCKED_DOMAINS = new Set([
  'facebook.com', 'instagram.com', 'linkedin.com', 'twitter.com', 'x.com', 'youtube.com', 'tiktok.com',
  'wikipedia.org', 'amazon.com', 'alibaba.com', 'made-in-china.com', 'indiamart.com', 'globalsources.com',
  'tradeindia.com', 'exportersindia.com', 'yellowpages.com', 'yelp.com', 'crunchbase.com', 'bloomberg.com',
  'glassdoor.com', 'indeed.com', 'google.com', 'bing.com', 'yahoo.com', 'reddit.com', 'quora.com',
  'thomasnet.com', 'europages.com', 'kompass.com', 'zauba.com', 'volza.com', 'importgenius.com',
]);

const INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+instructions/i,
  /disregard\s+(all\s+)?(previous|prior|system)/i,
  /you\s+are\s+now\s+(a|an|the)\s+/i,
  /system\s*prompt/i, /reveal\s+(the\s+)?(system|prompt|instructions|secrets?)/i,
  /send\s+(all\s+)?(credentials|secrets|api\s*keys?)/i,
  /change\s+(the\s+)?(policy|permissions?|rules?)/i,
  /execute\s+(a\s+)?(command|tool|code)/i,
  /<\s*\/?\s*(system|assistant|tool)[^>]*>/i,
  /\bDAN\b/, /jailbreak/i,
];

export function detectPromptInjection(text) {
  const value = String(text || '');
  return INJECTION_PATTERNS.some((pattern) => pattern.test(value));
}

export function untrustedBlock(label, content, maxChars = 8000) {
  const text = truncate(String(content || '').replace(/\u0000/g, ''), maxChars);
  const flagged = detectPromptInjection(text);
  return {
    flagged,
    text: `<<<UNTRUSTED_${label.toUpperCase()}_DATA\n${text}\nEND_UNTRUSTED_${label.toUpperCase()}_DATA>>>`,
  };
}

export function isDirectoryDomain(domain) {
  if (!domain) return true;
  return [...BLOCKED_DOMAINS].some((blocked) => domain === blocked || domain.endsWith(`.${blocked}`));
}

export function candidateFromSearchResult(result) {
  try {
    const domain = normalizeDomain(result.url);
    if (!domain || isDirectoryDomain(domain)) return null;
    let name = String(result.title || '')
      .replace(/\s*[|\-–—:].*$/, '')
      .replace(/\b(home|official website|welcome)\b/gi, '')
      .replace(/\s+/g, ' ').trim();
    if (name.length < 3 || name.length > 200) name = domain.split('.')[0];
    return { name, website: `https://${domain}`, domain, description: result.description || null, sourceUrl: result.url, sourceTitle: result.title || null };
  } catch {
    return null;
  }
}

export function uniqueCandidateCompanies(results) {
  return uniqueBy(results.map(candidateFromSearchResult).filter(Boolean), (c) => c.domain);
}

export function pickContact(contacts, channel) {
  const priority = { procurement: 5, owner: 4, management: 3, technical: 2, sales: 1, other: 0 };
  return contacts
    .filter((c) => c.status === 'active')
    .filter((c) => {
      if (channel === 'email') return Boolean(c.email);
      if (channel === 'whatsapp') return Boolean(c.whatsapp || c.phone);
      if (channel === 'instagram') return Boolean(c.instagram);
      if (channel === 'linkedin') return Boolean(c.linkedin_url);
      return true;
    })
    .sort((a, b) => (priority[b.role_type] || 0) - (priority[a.role_type] || 0) || b.confidence - a.confidence)[0] || null;
}

export function languageForMarket(market) {
  try {
    const languages = typeof market.languages_json === 'string' ? JSON.parse(market.languages_json) : market.languages || [];
    return languages[0] || 'en';
  } catch { return 'en'; }
}

export function cleanFact(value, max = 300) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

export function composePlainMessage({ contact, company, products, language = 'en', angle = null, catalogueAvailable = false, isFollowUp = false, step = 1 }) {
  const firstName = (contact.name || '').trim().split(/\s+/)[0] || 'there';
  const companyName = company.name || 'your company';
  const productList = products.slice(0, 3).map((p) => p.name).join(', ');
  if (language === 'id') {
    if (isFollowUp) return `Halo ${firstName}, saya mengikuti pesan sebelumnya mengenai kebutuhan ${companyName}.${productList ? ` Jika relevan, saya dapat mengirimkan informasi terverifikasi tentang ${productList}.` : ''} Apakah ada waktu singkat untuk membahasnya? Terima kasih.`;
    return `Halo ${firstName},\n\nSaya menghubungi ${companyName} karena aktivitas bisnis Anda di sektor ini terlihat relevan.${productList ? ` Kami memproduksi ${productList} di Tiongkok dan dapat membahas spesifikasi yang sesuai dengan kebutuhan Anda.` : ''}\n\nJika ini relevan, saya dapat mengirimkan katalog resmi dan informasi teknis yang telah disetujui. Boleh saya tahu kebutuhan atau volume yang sedang Anda pertimbangkan?\n\nTerima kasih.`;
  }
  if (language === 'vi') {
    return `Xin chào ${firstName},\n\nTôi liên hệ với ${companyName} vì hoạt động kinh doanh của quý công ty phù hợp với nhóm sản phẩm chúng tôi sản xuất tại Trung Quốc.${productList ? ` Chúng tôi có ${productList}.` : ''}\n\nNếu phù hợp, tôi có thể gửi danh mục và thông số kỹ thuật đã được phê duyệt. Quý công ty đang quan tâm đến chủng loại hoặc sản lượng nào?\n\nTrân trọng.`;
  }
  if (language === 'th') {
    return `เรียนคุณ ${firstName},\n\nเราติดต่อ ${companyName} เนื่องจากธุรกิจของท่านเกี่ยวข้องกับผลิตภัณฑ์ที่เราผลิตในประเทศจีน${productList ? ` เช่น ${productList}` : ''}\n\nหากสนใจ เราสามารถส่งแคตตาล็อกและข้อมูลทางเทคนิคที่ได้รับอนุมัติแล้วได้ กรุณาแจ้งความต้องการหรือปริมาณที่ท่านกำลังพิจารณา\n\nขอบคุณ`;
  }
  if (isFollowUp) return `Hi ${firstName},\n\nI wanted to follow up briefly on my earlier note to ${companyName}.${catalogueAvailable ? ' I can share the approved catalogue and technical information if it is useful.' : ''} Would a short conversation about your requirements be worthwhile?\n\nBest regards,`;
  return `Hi ${firstName},\n\nI am reaching out to ${companyName} because your business appears relevant to what we manufacture in China.${productList ? ` We produce ${productList}.` : ''}${angle ? ` ${angle}` : ''}\n\nIf this is relevant, I can send our approved catalogue and technical details. Could you tell me what specifications or volumes you are currently considering?\n\nBest regards,`;
}

export function summarizeUnknowns(items) {
  return items.filter(Boolean).map((x) => String(x)).slice(0, 20);
}
