export const DEFAULT_TARGETS = [{ uid: '2150758415', name: '孤烟暮蝉' }];

export function uidFromUrl(input, base = 'https://weibo.com/') {
  let url;
  try { url = new URL(input, base); } catch { return null; }
  if (!['weibo.com', 'www.weibo.com', 's.weibo.com', 'm.weibo.cn'].includes(url.hostname)) return null;
  const path = url.pathname.match(/^\/(?:u\/|profile\/)?(\d{5,20})\/?$/);
  if (path) return path[1];
  const legacy = url.pathname.match(/^\/p\/100505(\d{5,20})\/?$/);
  if (legacy) return legacy[1];
  return null;
}

export function parseTargets(text) {
  const result = new Map();
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    const [value, ...name] = line.trim().split(/[\s,，]+/);
    const uid = /^\d{5,20}$/.test(value) ? value : uidFromUrl(value);
    if (!uid) throw new Error(`第 ${index + 1} 行需要 UID 或微博主页链接`);
    result.set(uid, { uid, name: name.join(' ') || uid });
  }
  return [...result.values()];
}

const categories = [
  ['军武航天', /军事|军武|航天|军情|军迷|航空航天|国防|军评|兵器/],
  ['法治调查', /法律|法治|律师|调查记者|普法|检察|司法/],
  ['海外观察', /国际新闻|国际关系|国际时事|国际政治|海外观察|国际观察|外交|全球观察|驻外记者/],
  ['国内时政', /国内时政|时政|时事评论|政务|政策解读|政经评论/],
  ['社会热点', /社会新闻|社会热点|民生新闻|社会观察|热点评论|社会事件|民生观察/],
  ['综合媒体', /新闻|日报|晚报|电视台|广播台|融媒体|通讯社/]
];

function identify(user) {
  for (const [source, text] of [['认证', user.verified_reason], ['简介', user.description], ['昵称', user.screen_name]]) {
    if (typeof text !== 'string') continue;
    for (const [topic, pattern] of categories) {
      const keyword = text.match(pattern)?.[0];
      if (keyword) return { topic, source, keyword };
    }
  }
}

export function parsePage(payload) {
  if (Number(payload?.ok) !== 1) {
    const error = new Error(String(payload?.msg || payload?.message || '微博接口返回异常'));
    error.stop = Number(payload?.ok) === -100 || /登录|验证|频繁|访问|权限|login/i.test(error.message);
    throw error;
  }
  const data = payload.data || payload;
  if (!Array.isArray(data.users)) throw new Error('关注列表结构发生变化，缺少 users');
  const users = data.users.map(user => {
    const uid = String(user.idstr || user.id || '');
    if (!/^\d{5,20}$/.test(uid)) throw new Error('关注列表包含无效 UID');
    return { uid, name: String(user.screen_name || uid), evidence: identify(user) };
  });
  const total = data.total_number === undefined ? null : Number(data.total_number);
  if (total !== null && (!Number.isInteger(total) || total < 0)) throw new Error('关注列表总数字段无效');
  const next = data.next_cursor === undefined ? null : String(data.next_cursor);
  if (next !== null && !/^\d+$/.test(next)) throw new Error('关注列表分页字段无效');
  return { users, total, next, filtered: Boolean(Number(data.has_filtered_attentions || 0)) };
}

export function newScan(uid, whitelist = new Set()) {
  return { uid, whitelist, page: 1, pages: 0, seen: new Set(), matches: [], topics: [], filtered: false, total: null, status: 'pending', reason: '等待检查', checkedAt: null };
}

export function applyPage(state, payload, targets, maxPages = 250, now = Date.now()) {
  const data = parsePage(payload);
  const before = state.seen.size;
  const targetIds = new Set(targets.map(target => target.uid).filter(uid => !state.whitelist.has(uid)));
  for (const { evidence, ...user } of data.users) {
    if (state.seen.has(user.uid)) continue;
    state.seen.add(user.uid);
    if (state.whitelist.has(user.uid)) continue;
    if (state.seen.size <= 96 && evidence) state.topics.push({ ...user, ...evidence });
    if (targetIds.has(user.uid) && !state.matches.some(item => item.uid === user.uid)) state.matches.push(user);
  }
  state.total = data.total;
  state.filtered ||= data.filtered;
  state.pages += 1;
  state.checkedAt = now;
  const allFound = state.matches.length === targetIds.size;
  const noNew = state.seen.size === before;
  const ended = data.next === '0' || data.users.length === 0 || (data.total !== null && state.seen.size >= data.total);
  const capped = state.pages >= maxPages;
  if (allFound && (state.seen.size >= 96 || ended || noNew || capped)) {
    state.status = 'done';
    state.reason = targetIds.size ? '有效名单中的博主均已查到' : '自动快筛完成';
  } else if (ended || noNew || capped) {
    const incomplete = state.filtered || (data.total !== null && state.seen.size < data.total) || (!ended && (noNew || capped));
    state.status = incomplete ? 'partial' : 'done';
    state.reason = noNew && data.users.length ? '接口重复返回同一页' : capped && !ended ? '已到单用户分页上限' : incomplete ? '微博仅返回部分可见关注' : '已检查接口返回的可见关注';
  } else {
    state.page += 1;
    state.status = 'pending';
    state.reason = `已检查 ${state.seen.size} 位关注`;
  }
  return state;
}

export function cacheRecord(state) {
  return { uid: state.uid, page: state.page, pages: state.pages, scanned: state.seen.size, matches: state.matches, topics: state.topics, filtered: state.filtered, total: state.total, status: state.status, reason: state.reason, checkedAt: state.checkedAt };
}

export function cacheFresh(record, now = Date.now()) {
  if (!record?.topics || !['done', 'partial'].includes(record.status)) return false;
  const ttl = record.matches.length ? 6 * 3600_000 : 3600_000;
  return now - record.checkedAt >= 0 && now - record.checkedAt < ttl;
}
