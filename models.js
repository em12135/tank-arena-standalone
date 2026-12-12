// 选手名称下拉框里的 AI 型号预设：名字、厂商、固定颜色、搜索用的别名。
// 版本号是 2026 年 12 月查到的；没核实到具体版本的只列系列名。列表里没有的型号，直接在名称框里打字就行
(function (global) {
  'use strict';

  // keys：搜索时除了名字和厂商还会匹配的词（英文、拼音、外号）
  const MODEL_PRESETS = [
    { name: 'Claude Fable 5.2', vendor: 'Anthropic', color: '#d97757', keys: 'claude anthropic 克劳德' },
    { name: 'Claude Opus 5.5', vendor: 'Anthropic', color: '#b5482a', keys: 'claude anthropic 克劳德' },
    { name: 'Claude Sonnet 5.5', vendor: 'Anthropic', color: '#e39a3b', keys: 'claude anthropic 克劳德' },
    { name: 'Claude Haiku 5.5', vendor: 'Anthropic', color: '#8f5a3c', keys: 'claude anthropic 克劳德' },
    { name: 'GPT-6.3 Astra', vendor: 'OpenAI', color: '#146c43', keys: 'chatgpt openai astra6.3' },
    { name: 'GPT-6.2 Astra', vendor: 'OpenAI', color: '#0b7d62', keys: 'chatgpt openai astra6.2' },
    { name: 'GPT-6.2 Sol', vendor: 'OpenAI', color: '#19c37d', keys: 'chatgpt openai' },
    { name: 'Gemini 4 Argon', vendor: 'Google', color: '#4285f4', keys: 'google 谷歌 哈吉米 哈基米 hajimi' },
    { name: 'Gemini 3.8 Flash', vendor: 'Google', color: '#2bb5e8', keys: 'google 谷歌 哈吉米 哈基米 hajimi' },
    { name: 'Grok 4.7', vendor: 'xAI', color: '#4a4f5a', keys: 'xai musk 马斯克' },
    { name: 'Llama', vendor: 'Meta', color: '#3b5bdb', keys: 'meta facebook 羊驼' },
    { name: 'Mistral', vendor: 'Mistral AI', color: '#d9480f', keys: 'mistral le chat' },
    { name: 'DeepSeek', vendor: '深度求索', color: '#4d6bfe', keys: 'deepseek shenduqiusuo ds' },
    { name: 'Qwen4-Max', vendor: '阿里 通义千问', color: '#615ced', keys: 'qwen tongyi qianwen alibaba ali 千问' },
    { name: 'Kimi K3.1 Pro', vendor: '月之暗面', color: '#2c3e66', keys: 'kimi moonshot yuezhianmian' },
    { name: 'GLM', vendor: '智谱', color: '#0e9aa7', keys: 'glm zhipu chatglm 清言 qingyan' },
    { name: 'MiniMax M4', vendor: 'MiniMax', color: '#e0345c', keys: 'minimax 海螺 hailuo' },
    { name: '文心一言', vendor: '百度', color: '#d32f2f', keys: 'ernie wenxin yiyan baidu 文心' },
    { name: '腾讯混元', vendor: '腾讯', color: '#0077b6', keys: 'hunyuan tencent yuanbao 元宝 tengxun' },
    { name: '讯飞星火', vendor: '科大讯飞', color: '#f0582a', keys: 'spark xinghuo xunfei iflytek' },
    { name: '豆包', vendor: '字节跳动 · 整活', color: '#c58b4e', keys: 'doubao bytedance zijie seed 火山' },
    { name: '哈吉米', vendor: 'Gemini 的外号 · 整活', color: '#e6a817', keys: 'gemini google hajimi 哈基米 谷歌' },
    { name: '追踪者', vendor: '内置陪练', color: '#3a8a4a', keys: 'hunter zhuizongzhe 示例' },
    { name: '游荡者', vendor: '内置陪练', color: '#7b4fc9', keys: 'wanderer youdangzhe 示例' },
  ];

  // 比较前去掉大小写、空格和标点，所以 "gpt6.2sol"、"GPT 6.2 Sol" 都能对上
  const norm = s => String(s).toLowerCase().replace(/[\s\-_.·]+/g, '');

  function isSubsequence(q, text) {
    let i = 0;
    for (let j = 0; j < text.length && i < q.length; j++) if (text[j] === q[i]) i++;
    return i === q.length;
  }

  // 模糊匹配（漏打字母，比如 cld 找 Claude、gmn 找 Gemini）：查询的字符按顺序都出现，而且第一个字符要落在名字里某个词的开头。
  // 不加后面这个条件的话，随便几个字母都能在长名字里凑出来
  function fuzzyName(q, name) {
    const words = name.toLowerCase().split(/[\s\-_.·]+/).filter(Boolean);
    for (let i = 0; i < words.length; i++) {
      if (words[i][0] === q[0] && isSubsequence(q, words.slice(i).join(''))) return true;
    }
    return false;
  }

  // 按查询筛选并排序预设。查询为空时原样返回全部。
  // 先后顺序：名字开头一样 0，名字里包含 1，厂商或别名开头一样 2，厂商或别名里包含 3，名字模糊匹配 4
  function searchModels(query) {
    const q = norm(query || '');
    if (!q) return MODEL_PRESETS.slice();
    const hits = [];
    MODEL_PRESETS.forEach((m, i) => {
      const name = norm(m.name);
      let best = name.startsWith(q) ? 0 : name.includes(q) ? 1 : -1;
      if (best < 0) {
        for (const t of [m.vendor].concat(m.keys.split(' ')).map(norm)) {
          const r = t.startsWith(q) ? 2 : t.includes(q) ? 3 : -1;
          if (r >= 0 && (best < 0 || r < best)) best = r;
        }
      }
      if (best < 0 && q.length >= 2 && fuzzyName(q, m.name)) best = 4;
      if (best >= 0) hits.push({ m, best, i });
    });
    hits.sort((a, b) => a.best - b.best || a.i - b.i);
    return hits.map(h => h.m);
  }

  global.MODEL_PRESETS = MODEL_PRESETS;
  global.searchModels = searchModels;
})(typeof window !== 'undefined' ? window : globalThis);
