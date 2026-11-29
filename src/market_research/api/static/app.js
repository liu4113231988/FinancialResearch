/* Market Research · 前端逻辑 */
'use strict';
var API = '/api/v1';

// ==================================================================== 全局状态
const S = {
  cat: null,          // 目录（模型清单、已知基金）
  result: null,       // 当前分析结果
  holdings: null,     // 当前分析对应的持仓结果
  sel: null,          // 选中的模型 key
  best: null,         // 当前"最佳"模型 key
  params: {},         // 每个模型的超参覆盖
  rollWin: 120,
  lookback: 10,       // 趋势状态的回看窗口（交易日，1~20）
  charts: {},         // echarts 实例缓存
};

// 主题在文档解析前由 index.html 的内联脚本写入 data-theme；图表色板随之切换，
// 顶栏按钮保存偏好后重载页面，使所有 echarts 实例用新色板重建。
const DARK_THEME = document.documentElement.dataset.theme === 'dark';
(function initThemeToggle(){
  const button = document.getElementById('themeToggle');
  if (!button) return;
  button.textContent = DARK_THEME ? '浅色' : '深色';
  button.addEventListener('click', () => {
    const next = DARK_THEME ? 'light' : 'dark';
    try { localStorage.setItem('fil-theme', next); } catch (e) {}
    document.documentElement.dataset.theme = next;
    location.reload();
  });
})();

const $ = (id) => document.getElementById(id);
const fmtPct = (v, d = 2) => (v === null || v === undefined || Number.isNaN(v))
  ? '—' : (v * 100).toFixed(d) + '%';
const fmtNum = (v, d = 3) => (v === null || v === undefined || Number.isNaN(v))
  ? '—' : Number(v).toFixed(d);
const fmtSign = (v, d = 3) => (v === null || v === undefined || Number.isNaN(v))
  ? '—' : (v >= 0 ? '+' : '') + Number(v).toFixed(d);
const fmtPctSign = (v, d = 2) => (v === null || v === undefined || Number.isNaN(v))
  ? '—' : (v >= 0 ? '+' : '') + (v * 100).toFixed(d) + '%';

// 把纯文本插进 innerHTML 前必须转义，防止后端字段里混入 < > & " ' 时被当成 HTML。
// 数字、已格式化字符串和服务端刻意生成的富文本（如 insights.text）不走这里。
function escapeHtml(s) {
  if (s === null || s === undefined) return '';
  return String(s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// A股习惯：涨红跌绿（浅色主题降低饱和度以保证可读性）
const UP = DARK_THEME ? '#ef4a4a' : '#d93025';
const DOWN = DARK_THEME ? '#12b886' : '#0f8a5f';
const FLAT = DARK_THEME ? '#8b98ab' : '#718592';
const colOf = (v) => v > 0 ? UP : v < 0 ? DOWN : FLAT;

// ============================================================ 指标词典
// 每个指标给三段：是什么 / 怎么算 / 怎么看。
// 写作原则：用大白话，不拿术语解释术语；「怎么看」必须给出可操作的判据
//           （多大算大、方向如何、什么情况下会误导）。
const METRICS = {
  // ---------------- 净值与风险 ----------------
  latest_nav: {
    what: '复权后的累计净值，把历次分红再投资也算进去了。',
    how: '用基金公布的<b>单位净值</b>与<b>累计净值</b>还原分红，再累乘得到；'
      + '这样不同基金之间才可比。',
    read: '只比较绝对高低没有意义（不同基金成立时点不同），'
      + '要看它的<b>走势斜率</b>和<b>回撤幅度</b>。',
  },
  total_return: {
    what: '整个统计区间内一共涨了多少（含分红再投资）。',
    how: '<code>末值 / 初值 − 1</code>。',
    read: '区间越长越容易“看起来很大”。2016 年至今的 10 年区间里，'
      + '翻倍并不罕见，别把它当成“年化 100%”。',
  },
  ann_return: {
    what: '把区间总收益折算成“平均每年赚多少”，方便跨基金、跨区间比较。',
    how: '<code>(1 + 累计收益)^(252 / 交易日数) − 1</code>，'
      + '按每年 252 个交易日折算。',
    read: '这是<b>历史回溯</b>，不是预期收益。A 股主动权益基金'
      + '在 2016 年以来的区间里，年化 10%~25% 都常见；'
      + '但同一只基金换个起点就能差很多，<b>务必结合最大回撤一起看</b>。',
  },
  ann_vol: {
    what: '收益的波动程度，也就是“净值上下颠簸得有多厉害”。',
    how: '日收益的<b>标准差 × √252</b>（年化）。',
    read: 'A 股主动权益基金通常 18%~28%。'
      + '它衡量的是<b>颠簸</b>不是<b>亏损</b>，但颠簸大的基金在下跌段通常也更狠。',
  },
  vol60: {
    what: '最近 60 个交易日（约 3 个月）的年化波动。',
    how: '最近 60 日日收益标准差 × √252。',
    read: '用来判断<b>当下</b>的风险水平是否比长期平均更高。'
      + '明显高于历史年化波动时，说明市场正在剧烈变化，'
      + '此时任何模型（包括本页的拟合）都会更不可靠。',
  },
  max_dd: {
    what: '从历史最高点跌到最低点的最大幅度，衡量“最难受的时候有多难受”。',
    how: '逐日计算 <code>当前净值 / 历史最高净值 − 1</code>，取最小值。',
    read: '<b>这是持有体验的核心指标</b>，比年化收益更重要。'
      + '主动权益基金 40%~60% 的回撤并不罕见。'
      + '如果一次 50% 的回撤就会让你中途赎回，那这只基金就不适合你，'
      + '无论它的年化多好看。',
  },
  monthly_win: {
    what: '月度收益为正的月份占比。',
    how: '统计所有完整自然月，算涨的月份比例。',
    read: '长期看 55%~65% 属于正常。它和夏普相关但不等价：'
      + '夏普还考虑了“赢的时候赢多少”。',
  },
  cumulative: {
    what: '某个方案在回测区间内累计的收益（含交易成本）。',
    how: '把每日净收益连乘起来。',
    read: '和年化收益是同一件事的两种表达。'
      + '看方案对比时，<b>年化更直观、累计更适合看绝对金额</b>。',
  },

  // ---------------- 拟合质量 ----------------
  oos_r2: {
    what: '样本外 R²：用“上一段时间学到的指数组合”去解释“接下来一段”的基金收益，'
      + '能解释掉多少比例的波动。',
    how: '滚动窗口 252 日拟合一次，权重冻结；'
      + '下一段用这组权重合成基准，算 <code>1 − 残差方差 / 基金方差</code>。',
    read: '<b>这是本页所有排名的唯一依据。</b>'
      + '0.9 以上说明风格清晰且稳定；'
      + '0.6~0.8 属于风格不鲜明或正在变化；'
      + '低于 0.5 通常意味着<b>仓位假设失配</b>（见「隐含股票仓位」）'
      + '而不是"没有风格"，应先看那条提示再下结论。',
  },
  fit_r2: {
    what: '窗口内 R²：模型在它“自己见过”的那些数据上的拟合度。',
    how: '每个滚动窗口内直接算 <code>1 − 残差方差 / 基金方差</code>。',
    read: '<b>高不代表能预测</b>。树模型、核方法、神经网络这类黑箱'
      + '天然能把这个数做到 1.00，那只是“背下了历史”。'
      + '所以它不能用来排名，只能用来和样本外 R² 对比。',
  },
  gap: {
    what: '过拟合程度：窗口内 R² 比样本外 R² 高多少。',
    how: '<code>窗口内 R² − 样本外 R²</code>。',
    read: '经验判据：<b>&gt; 0.08 就算过拟合明显</b>，'
      + '说明模型学到的那些细节换到新数据就不成立了。'
      + '黑箱模型这个差值通常远大于线性约束类，'
      + '这也是本页优先推荐可解释模型的理由。',
  },
  oos_te: {
    what: '年化跟踪误差：基金实际收益与合成基准收益之间偏离的幅度。',
    how: '<code>日残差的标准差 × √252</code>（样本外口径）。',
    read: '和 R² 是同一件事的两面：<b>TE 越小 = 基金越像那个指数组合</b>。'
      + '主动基金一般 4%~10%；'
      + '超过 12% 说明它要么风格很不稳定，要么仓位假设不对。',
  },
  win: {
    what: '方向一致率：基金和合成基准当天“同涨同跌”的比例。',
    how: '统计 <code>sign(基金日收益) == sign(基准日收益)</code> 的天数占比。',
    read: '这是比 R² 更“粗糙”但更直观的指标，正常在 60%~75%。'
      + '它高而 R² 低，通常说明<b>方向对但幅度不对</b>（仓位差）；'
      + '两者都低才是真的没拟合上。',
  },
  beta: {
    what: '隐含股票仓位：模型反推出的“这只基金有多少钱真的买了股票”。',
    how: '不做固定 90% 的假设，而是让模型自己去估计'
      + '“基金总波动 / 基准波动”这个比例（即隐含 β）。'
      + '只在【仓位约束自适应】开启时生效。',
    read: '<b>这是全页最容易误判的一项。</b>'
      + '如果它显著低于 90%（例如 30%），'
      + '说明合成基准按满仓构建、而基金其实大半是债或现金，'
      + '于是<b>低 R² 反映的是仓位差异，不是风格识别失败</b>。'
      + '遇到这种情况请把「仓位约束自适应」打开重跑。',
  },
  vol_ratio: {
    what: '合成基准的波动是基金自身波动的几倍。',
    how: '<code>基准年化波动 / 基金年化波动</code>。',
    read: '正常接近 1。远大于 1（比如 2 倍以上）'
      + '说明基准“太猛”了，通常就是仓位假设过高造成的，'
      + '此时 R² 会被系统性压低。',
  },
  n_weights: {
    what: '有效权重数：这只基金实际被归因到了几个指数上。',
    how: '统计权重超过阈值（如 1%）的指数个数。',
    read: '3~6 个最可读；'
      + '几十个说明权重被摊薄成了噪声，'
      + '这时“食品饮料 59% + 家用电器 24%”那种清晰结论就不成立了。',
  },
  elapsed: {
    what: '该模型完成全部滚动拟合所用的时间（秒）。',
    how: '实测墙钟时间。',
    read: '只影响使用体验。'
      + '但它常常和复杂度相关：<b>耗时高、样本外 R² 却不高的模型，'
      + '性价比就是负的</b>。',
  },
  interpretable: {
    what: '该模型的权重能不能当成“真实可买的持仓组合”来读。',
    how: '线性约束类（弹性网 / Lasso / Ridge / TopK / PCR）可解释；'
      + '树 / 核 / 神经网络类不可解释。',
    read: '<b>这是选择模型时最该优先看的一列。</b>'
      + '黑箱模型输出的数字只是“重要性排序”，'
      + '不能理解成“这只基金买了 30% 白酒”，照着它调仓会出错。',
  },

  // ---------------- 回测评价 ----------------
  sharpe: {
    what: '夏普比率：每承担一单位波动能换来多少超额收益。',
    how: '<code>(几何年化收益 − 无风险利率) / 年化波动</code>。',
    read: '长期 0.5 以上算不错，1.0 以上很好。'
      + '但它<b>对“低仓位”有天然偏爱</b>——仓位低、波动小，夏普就好看。'
      + '所以本页必须配「恒定仓位对照」一起看，'
      + '单看夏普会被仓位差异骗到。'
      + '<br><b>注意口径</b>：这里用的是<b>几何</b>年化收益。'
      + '业界默认的 Sharpe 用<b>算术</b>年化收益，见「算术夏普」。',
  },
  sharpe_arith: {
    what: '算术夏普：用<b>算术</b>年化收益算的夏普，业界默认口径。',
    how: '<code>(算术年化收益 − 无风险利率) / 年化波动</code>，'
      + '即 <code>mean(日超额) × 252 / (std × √252)</code>。',
    read: '与「信息比率 IR」可直接对照（IR 的分母是<b>超额</b>波动）。'
      + '波动越大，它与几何夏普差得越多；两者接近说明路径平滑。',
  },
  win_rate: {
    what: '多头胜率：给出做多信号的那些天里，未来真的上涨的比例。',
    how: '分母只计<b>有完整前瞻收益</b>的天数。'
      + '窗口尾部没有未来数据的天数被剔除，不会算成"猜错"。',
    read: '<b>必须连"有效标签数"一起看。</b>若有效标签远少于样本天数，'
      + '这个胜率的置信度很低，不能当作"预测准确率"。',
  },
  calmar: {
    what: 'Calmar 比率：年化收益 ÷ 最大回撤。',
    how: '<code>年化收益 / |最大回撤|</code>。',
    read: '它比夏普更贴近持有体验，因为它惩罚的是<b>最难受的那一段</b>'
      + '而不是平均颠簸。0.5 以上算健康。',
  },
  avg_pos: {
    what: '该方案在回测区间内的平均持仓比例（时间加权）。',
    how: '对每日仓位取时间平均，不是“买卖次数平均”。',
    read: '<b>读所有超额指标前必须先看这个数。</b>'
      + '平均仓位 40% 的策略天然比 100% 的少赚、少跌，'
      + '直接比收益毫无意义。'
      + '这正是本页为每个方案单独配一个「恒定仓位对照」的原因。',
  },
  turnover: {
    what: '年化换手：平均每年要买卖相当于整个持仓多少倍的量。',
    how: '把每日仓位变动绝对值累加，再除以年数。'
      + '买一次卖一次（0%→100%→0%）计为 2。',
    read: '<b>换手是交易成本敏感度的直接放大器</b>'
      + '（成本影响 ≈ 换手 × 单边费率）。'
      + '年换手 0.3 意味着三年才动一次，几乎不受费率影响；'
      + '年换手 1.4 意味着成本从 0.15% 抬到 1.5% 时'
      + '净贡献会多掉约 1.9 个百分点。'
      + '场外基金真实申赎费率是场内 ETF 的十倍，'
      + '所以高换手策略基本只能在场内执行。',
  },
  rank_ic: {
    what: 'RankIC：当日信号排名与未来收益排名的相关性。',
    how: '每日算信号值与未来 5 日收益的<b>秩相关</b>，再取时间平均。',
    read: '正数 = 信号方向对（信号高→未来涨得多）。'
      + '日频择时里 |RankIC| 能稳定到 0.03 已属不易。'
      + '<b>本项目 14 只基金实测均值为负</b>，'
      + '所以这个数在这里主要起“证伪”作用。',
  },
  icir: {
    what: 'ICIR：RankIC 的稳定性，即“信号方向对得有多一贯”。',
    how: '<code>RankIC 均值 / RankIC 标准差</code>。',
    read: '比单看 RankIC 更严格：均值高但不稳定（ICIR 低）'
      + '意味着信号只在少数时段有效，'
      + '<b>这种策略在实盘上会赚赚赔赔然后被手续费磨平</b>。',
  },
  timing_contrib: {
    what: '择时净贡献：该方案相对它<b>自己那份</b>恒定仓位对照的超额。',
    how: '<code>方案指标 − 同平均仓位恒定仓位方案的指标</code>。',
    read: '<b>这是本项目唯一认可的“择时能力”度量。</b>'
      + '为什么必须各自配对：平均仓位 100% 的方案减去平均 43% 的对照，'
      + '会凭空得到 +12% 的“超额年化”，那纯粹是仓位差。'
      + '只有平均仓位一致时，差值才代表择时。'
      + '接近 0 = 择时没有价值；为正才说明真的择对了。',
  },
  control: {
    what: '恒定仓位对照：一个“死拿着不动”的基准方案。',
    how: '仓位固定等于被测方案的时间平均仓位，'
      + '只在建仓时交易一次，之后永不调仓。',
    read: '它的作用是回答：<b>“如果我只是保持同样的平均仓位、'
      + '完全不做择时，结果会怎样？”</b>'
      + '被测方案跑不赢它，就说明所有交易都是负价值。',
  },
  health_score: {
    what: '健康分：把四个拟合诊断压缩成的一个 −1 ~ +1 的分数，'
      + '用来判断“这只基金的风格模型还准不准”。',
    how: '四个诊断分项（R² 相对下降、TE 扩张、alpha 的 t 值、权重漂移速度）'
      + '各映射到 [−1, +1]，再按 <code>最差项 × 0.6 + 整体均值 × 0.4</code> 合成。',
    read: '<b>接近 +1 = 一切正常，无需动作。</b>'
      + '之所以要“最差项占大头”，是因为四个分量描述的是'
      + '互相独立的失效模式，任何一个严重恶化都值得警惕；'
      + '而“整体均值”那一项是为了防止被最吵的单个分量牵着走——'
      + '<b>单项抖动不足以动手，需要整体也在恶化</b>。',
  },
  exit_line: {
    what: '离场线：健康分跌破它并<b>持续 10 个交易日</b>才真正卖出。',
    how: '默认 −0.5，事先固定，不依据回测结果调整。',
    read: '要求“连续 10 日”是为了滤掉单日尖峰（例如某天 TE 异常跳升）。'
      + '这个阈值不是调优出来的，而是按<b>各分量自身的噪声幅度</b>标定的，'
      + '所以不应再拿回测表现去回调它。',
  },
  enter_line: {
    what: '买入线：健康分回升到它之上并持续，才重新买入。',
    how: '默认 −0.2。',
    read: '它与离场线之间的 −0.5 ~ −0.2 叫<b>迟滞带</b>，'
      + '作用是防止健康分在阈值附近来回穿梭时'
      + '把仓位反复买卖、被手续费磨死。',
  },
  c_r2: {
    what: '拟合优度的恶化程度：当前的 R² 比它自己两年来的常态低多少。',
    how: '<code>(当前R² − 两年中位R²) / 20pp</code>，截断到 [−1, +1]。',
    read: '用<b>相对自身</b>而不是绝对水位，'
      + '是因为不同基金的 R² 天生差很多'
      + '（消费类 0.95、轮动型 0.6）。'
      + '用绝对阈值判“不健康”，等于永久判低 R² 的基金出局。',
  },
  c_te: {
    what: '跟踪误差的扩张倍数：现在的 TE 是常态的几倍。',
    how: '<code>(1.6 − 当前TE/两年中位TE) / 0.6</code>，截断到 [−1, +1]。',
    read: 'TE 扩张说明<b>基金的风险结构变了</b>'
      + '（可能是风格切换、也可能是基金经理在赌方向）。'
      + '扩张 60% 归零、扩张 120% 触底。',
  },
  c_alpha: {
    what: '实现 alpha 的显著性：基金相对<b>自己的复制组合</b>跑赢还是跑输，'
      + '这个偏离在统计上有多可信。',
    how: '先算超额收益的 t 值（2 年滚动窗口），'
      + '再 <code>t / 3</code> 截断到 [−1, +1]。',
    read: '这是四个分量里<b>经济含义最清晰</b>的一个：'
      + '判断的是“基金经理的选股能力是否真的在衰减”。'
      + '之所以用 t 值而不是原始 alpha，'
      + '是因为原始 alpha 的噪声比它本身还大得多。'
      + '<code>t ≤ −3</code>（约年化跑输 13%）才算严重钝化。',
  },
  c_drift: {
    what: '风格漂移速度：模型权重相对上一次重估变了多少。',
    how: '<code>Σ|Δw|</code> 再取 3 日平滑，'
      + '与自身两年常态比较，换算到 [−1, +1]。',
    read: '漂移剧烈说明<b>风格不稳定</b>——'
      + '今天消费明天科技，那么“风格穿透”的结论本身就靠不住了。'
      + '注意 20 日重估的基金天生漂移更大，所以同样必须用相对口径。',
  },

  // ---------------- 趋势状态（描述性） ----------------
  trend_state: {
    what: '按「高低点结构」给合成基准贴的形态标签，'
      + '只有五档：上升、下降、震荡、拐头向上、拐头向下。',
    how: '取最近 N 个交易日为一组、紧邻的再前 N 日为一组，比较两组的极值：'
      + '<b>高点抬高且低点抬高 → 上升</b>；<b>高点降低且低点降低 → 下降</b>；'
      + '其余 → 震荡。拐头另需四个条件同时成立（见「回看窗口」）。',
    read: '<b>这是形态描述，不是买卖建议、不含任何持仓含义。</b>'
      + '本项目已用 14 只基金做样本外检验证明：日频方向信号无法超越恒定仓位对照'
      + '（RankIC 均值 −0.073，13/14 只为负）。'
      + '它唯一的用途是让你"用一句话说出这段走势长什么样"。'
      + '实测该判据并非纯噪声：真实序列的方向性标签占比比打乱时间顺序后高 '
      + '<b>25~28 个百分点</b>，说明它确实抓到了短期结构。',
  },
  trend_lookback: {
    what: '回看窗口 N：判定时用最近多少个交易日的数据。'
      + '本页可选 1 / 2 / 3 / 5 / 10 / 20 个交易日。',
    how: 'N 决定两组窗口各取多少天。N=1 时只比较今昨两日收盘；'
      + 'N=20 时比较最近 20 日与之前 20 日的高低点。',
    read: '<b>N 越大，状态越稳定，但也越迟钝。</b>'
      + '实测（4 只基金合成基准，2368 个交易日）体制态的平均段长：'
      + '<b>N=5 → 3.4 天，N=10 → 5.3 天，N=20 → 7.4 天</b>。'
      + 'N=1 会退化成"单日涨跌"——判不出震荡，也判不出拐头。'
      + '默认 10 日（约两个交易周），是能读出形态与灵敏度之间的折中。'
      + '状态卡里会实时显示当前 N 下的历史段长，可直接核对它是否可读。',
  },

  // ---------------- 稳健性统计 ----------------
  n_eff: {
    what: '有效独立样本量：N 只基金的“超额收益”在统计上相当于几个互不相关的观测。',
    how: '<code>(Σλ)² / Σλ²</code>，λ 是横截面相关矩阵的特征值。',
    read: '<b>本项目最核心的一条方法论。</b>'
      + '14 只基金如果超额高度同步（都靠同一个市场信号），'
      + 'n_eff 可能只有 2~3，那“14 只里 12 只为正”≈“3 只里 2.5 只为正”，'
      + '证据强度被严重高估。'
      + '实测：长周期趋势 n_eff=2.30（几乎无用），'
      + '健康门控 n_eff=8.80（真的接近 14 份证据）。'
      + '<b>看到任何“N 只为正”的结论，先问 n_eff 是多少。</b>',
  },
  boot_p: {
    what: '移动块 bootstrap 的 p 值：'
      + '“如果策略完全没有预测能力，出现当前这种结果的可能性有多大”。',
    how: '先把每只基金的超额序列减去均值（构造“无能力”的零假设），'
      + '再用 60 日移动块重采样 2000 次。'
      + '<b>所有基金共用同一组重采样日期</b>，'
      + '否则等于假设 14 个观测互不相关，恰好抹掉要检验的东西。',
    read: '<b>小于 0.05 才算显著。</b>'
      + '本项目实测：长周期趋势 0.147、波动率目标 0.432（都不显著），'
      + '健康门控 0.029（显著）。'
      + '注意 p 值只回答“是不是运气”，不回答“能赚多少钱”——'
      + '仍要结合效应量一起看。',
  },
  pc1: {
    what: '第一主成分解释方差：14 只基金的超额收益里，'
      + '有多少比例可以被<b>同一个共同因子</b>解释。',
    how: '对超额收益矩阵做 PCA，取最大特征值占总特征值的比例。',
    read: '越低越好。'
      + '超过 50% 说明这些基金的“超额”其实大部分是同一个信号，'
      + '“跨基金一致”就是假的一致。'
      + '实测：长周期趋势 63%（几乎全同步）、健康门控 16.5%（各自独立）。',
  },
  nw_t: {
    what: 'Newey-West t 值：单只基金的超额收益在统计上是否显著（已修正自相关）。',
    how: '对超额序列做 NW 自相关调整后算 t 值，|t| > 1.96 即 5% 水平显著。',
    read: '这是<b>最严格的逐基金检验</b>。'
      + '本项目三个策略都是 0/14 显著 —— '
      + '说明没有任何单只基金的超额站得住，'
      + '显著性（如果有）完全来自横截面聚合。'
      + '这一点必须如实报告，不能只报 p 值。',
  },
};

// ------------------------------------------------ 提示触发器
// 用法：mh('oos_r2', '样本外 R²') → 带下划线与 ? 图标、可悬停解释的标签
function mh(key, text) {
  if (!METRICS[key]) return text;
  return `<span class="mh" data-m="${key}">${text}<i class="mi">?</i></span>`;
}

// 全局浮层：hover 触发（桌面），click 触发（触屏）
(function initMetricTip() {
  const tip = document.createElement('div');
  tip.id = 'mtip';
  document.body.appendChild(tip);
  let cur = null;

  // 放置策略：优先正下方 → 正上方 → 右侧 → 左侧 → 强制钳位。
  // 之所以要「左右」这一档：解释文字较长（300~400px 高），
  // 在 600px 以下的窗口里上下都放不下，只钳到角落会正好盖住被悬停的标签，
  // 用户一边看解释一边看不到自己在问哪个指标。
  function place(el) {
    const r = el.getBoundingClientRect();
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    const vw = window.innerWidth, vh = window.innerHeight;
    const M = 8;
    const clampX = (x) => Math.max(M, Math.min(x, vw - tw - M));
    const clampY = (y) => Math.max(M, Math.min(y, vh - th - M));

    // 1) 正下方   2) 正上方（水平居中于标签）
    if (r.bottom + 9 + th <= vh - M) {
      tip.style.left = clampX(r.left + r.width / 2 - tw / 2) + 'px';
      tip.style.top = (r.bottom + 9) + 'px';
      return;
    }
    if (r.top - th - 9 >= M) {
      tip.style.left = clampX(r.left + r.width / 2 - tw / 2) + 'px';
      tip.style.top = (r.top - th - 9) + 'px';
      return;
    }
    // 3) 右侧   4) 左侧（垂直居中于标签）
    const yc = clampY(r.top + r.height / 2 - th / 2);
    if (r.right + 9 + tw <= vw - M) {
      tip.style.left = (r.right + 9) + 'px';
      tip.style.top = yc + 'px';
      return;
    }
    if (r.left - tw - 9 >= M) {
      tip.style.left = (r.left - tw - 9) + 'px';
      tip.style.top = yc + 'px';
      return;
    }
    // 5) 都放不下（窗口极小）：钳位兜底
    tip.style.left = clampX(r.left + r.width / 2 - tw / 2) + 'px';
    tip.style.top = clampY(r.bottom + 9) + 'px';
  }

  function show(el) {
    const m = METRICS[el.dataset.m];
    if (!m) return;
    // ★ 小标题必须用独立的类（.t-k），不能用 <b>：
    //   CSS 里若写成 `.t-row > b{display:block}`，会把正文里所有作强调用的
    //   <b> 一并变成块级元素，句子会被拆成一行一个词。
    tip.innerHTML = `<div class="t-hd">${escapeHtml(m.title || el.textContent.trim())}</div>`
      + `<div class="t-row"><span class="t-k">是什么</span>${m.what}</div>`
      + (m.how ? `<div class="t-row"><span class="t-k">怎么算</span>${m.how}</div>` : '')
      + (m.read ? `<div class="t-row"><span class="t-k">怎么看</span>${m.read}</div>` : '');
    tip.classList.add('on');
    cur = el;
    place(el);
  }
  function hide() { tip.classList.remove('on'); cur = null; }

  // 单一 mouseover 处理器：进入 .mh 就显示，离开到别处就隐藏。
  // 比 mouseover + mouseout 配对更稳（子元素 i.mi 会造成边界抖动）。
  document.addEventListener('mouseover', (e) => {
    const el = e.target.closest ? e.target.closest('.mh') : null;
    if (!el) { if (cur) hide(); return; }
    if (el !== cur) show(el);
  });
  // 触屏：点一下显示，点别处收起；滚轮/滚动时收起
  document.addEventListener('click', (e) => {
    const el = e.target.closest ? e.target.closest('.mh') : null;
    if (el) { el === cur ? hide() : show(el); }
    else hide();
  });
  window.addEventListener('scroll', hide, true);
  window.addEventListener('resize', hide);
})();

async function api(path, opts) {
  const r = await fetch(path, opts);
  if (!r.ok && r.status !== 202) {
    let msg = `HTTP ${r.status}`;
    try { msg = (await r.json()).error || msg; } catch (e) { }
    const retryAfter = r.headers && r.headers.get ? r.headers.get('Retry-After') : null;
    const err = new Error(apiErrorText(r.status, msg, retryAfter));
    err.status = r.status; err.retryAfter = retryAfter;
    throw err;
  }
  return r.json();
}
// 429/409/404 的含义完全不同：队列忙要等、任务取消或状态冲突要重发、
// 结果过期要重新分析。统一显示后端 message 时用户看不出下一步该做什么。
function apiErrorText(status, message, retryAfter) {
  const hint = {
    429: '任务队列忙，请稍后重试' + (retryAfter ? `（约 ${retryAfter} 秒后可再试）` : '') + '。',
    409: '该任务已取消或状态冲突，请重新发起分析。',
    404: '任务或结果已过期，请重新发起分析。',
    503: '存储正忙，请稍后重试。',
  }[status];
  return hint ? `${hint}（${message}）` : message;
}
function showAlert(msg) {
  const a = $('alert');
  if (!msg) { a.hidden = true; return; }
  a.textContent = msg; a.hidden = false;
  window.scrollTo({ top: 0, behavior: 'smooth' });
}
// （已删除从未被调用的 busy() 与对应的 #loading 遮罩）

// 代码合法但名录里查不到时给个提示。后端只读本地名录缓存（不联网）：
// found=false 表示名录确实拉到过且没有这只基金；found=null 表示这次没查。
// 两者不能混为一谈 —— 只在 false 时提示，且不阻断分析。
async function checkName(code, token = fundGeneration) {
  try {
    const r = await api(`${API}/name/${code}`);
    if (token === fundGeneration && (!window.MarketApp || MarketApp.kind === 'fund')
        && $('codeInput').value.trim() === code && r && r.found === false && !r.error) {
      showAlert(`未在基金名录中查到 ${code}，请确认代码是否正确。`);
    }
  } catch (e) { /* 名录查询失败不阻断主流程 */ }
}

// ==================================================================== 本地持久化
// 页面恢复与自选（P1 修复轮关闭项）：纯 localStorage，不依赖后端；
// 无痕/隐私模式下静默降级为"无记忆"，绝不因存储失败打断分析。
const LS = {
  get(key, fallback) {
    try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; }
    catch (e) { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); }
    catch (e) { /* 配额满 / 禁用存储：记忆功能失效但页面照常工作 */ }
  },
};
const WATCH_KEY = 'fil_watchlist', LAST_KEY = 'fil_last_run';

// 自选按资产种类隔离：基金用旧 key（兼容已存数据），股票/指数各自独立。
// 否则在股票页加入的代码会混进基金下拉，反之亦然。
function currentKind() {
  return (window.MarketApp && MarketApp.kind) || 'fund';
}
function watchKey() {
  const k = currentKind();
  return k === 'fund' ? WATCH_KEY : `fil_watchlist_${k}`;
}
function validWatchCode(code, kind) {
  if (typeof code !== 'string') return false;
  return kind === 'fund'
    ? /^\d{6}$/.test(code)
    : /^(sh|sz|bj)?\d{6}$/i.test(code);
}
// 归一化：localStorage 可能因旧版本/手动写入存成非数组或含非法代码，
// 一律清洗成合法字符串数组，避免 forEach/includes 在脏数据上抛错。
function getWatchlist() {
  const kind = currentKind();
  const raw = LS.get(watchKey(), []);
  if (!Array.isArray(raw)) return [];
  return raw.filter(c => validWatchCode(c, kind));
}
function setWatchlist(codes) { LS.set(watchKey(), codes); }

function renderWatchlist() {
  const sel = $('watchSel');
  if (!sel || !$('btnWatch')) return;          // 兼容旧缓存页面缺控件
  const kind = currentKind();
  const codes = getWatchlist();
  // 三种资产各自一份自选池；基金沿用旧 key 兼容既有数据，股票/指数各用独立 key。
  const pool = kind === 'fund'
    ? (S.cat?.known_funds || [])
    : ((kind === 'stock' ? S.cat?.assets?.stocks : S.cat?.assets?.indices) || []);
  const names = Object.fromEntries(pool.map(item => [item.code, item.name]));
  // 名录加载完成后，剔除已从研究范围移除的失效代码；名录尚未就绪时不过滤，
  // 否则会把所有自选一次性隐藏。写回 localStorage 由切片外的 pruneWatchlist 做。
  const visible = pool.length ? codes.filter(code => names[code] !== undefined) : codes;
  sel.innerHTML = '';
  const head = document.createElement('option');
  head.value = '';
  head.textContent = visible.length ? `— 自选 (${visible.length}) —` : '— 自选 —';
  sel.appendChild(head);
  visible.forEach(code => {
    const opt = document.createElement('option');
    opt.value = code;
    opt.textContent = `${code} ${names[code] || ''}`.trim();
    sel.appendChild(opt);
  });
  const typed = $('codeInput').value.trim();
  const current = kind === 'fund' ? (S.result?.code || typed) : typed;
  $('btnWatch').textContent = visible.includes(current) ? '★' : '☆';
}
function toggleWatchlist() {
  pruneWatchlist();
  const kind = currentKind();
  const label = {fund: '基金', stock: '股票', index: '指数'}[kind];
  const typed = $('codeInput').value.trim();
  const code = kind === 'fund' ? (S.result?.code || typed) : typed;
  if (!validWatchCode(code, kind)) {
    const example = kind === 'fund' ? '110022' : kind === 'stock' ? '600519' : 'sh000300';
    showAlert(`请先输入有效的${label}代码，例如 ${example}`);
    return;
  }
  const codes = getWatchlist();
  const i = codes.indexOf(code);
  if (i >= 0) { codes.splice(i, 1); showAlert(`已把 ${code} 移出${label}自选。`); }
  else { codes.push(code); showAlert(`已把 ${code} 加入${label}自选。`); }
  setWatchlist(codes);
  renderWatchlist();
}
// 物理清理放在 renderWatchlist 之外：前端回归会把 renderWatchlist 单独切片到
// vm 里求值，那个上下文没有 LS/setWatchlist，不能在切片内引用。
function pruneWatchlist() {
  if (!S.cat) return;
  const kind = currentKind();
  const pool = kind === 'fund' ? (S.cat.known_funds || [])
    : ((kind === 'stock' ? S.cat.assets?.stocks : S.cat.assets?.indices) || []);
  if (!pool.length) return;
  const known = new Set(pool.map(item => item.code));
  const codes = getWatchlist();
  const valid = codes.filter(code => known.has(code));
  if (valid.length !== codes.length) setWatchlist(valid);
}
function saveLastRun(state) { LS.set(LAST_KEY, state); }
// 页面恢复：只回填表单（代码/区间/模型/精度），不自动触发分析 ——
// 分析要占任务队列名额，页面打开不应有副作用；用户确认后点「开始分析」。
function restoreLastRun() {
  const saved = LS.get(LAST_KEY, null);
  if (!saved) return;
  if (saved.code && /^\d{6}$/.test(saved.code) && !$('codeInput').value.trim())
    $('codeInput').value = saved.code;
  if (saved.start && saved.end) {
    $('windowSel').value = 'custom';
    $('fundStart').value = saved.start;
    $('fundEnd').value = saved.end;
  }
  if (Array.isArray(saved.models) && saved.models.length) applyPreset(saved.models);
  if (saved.rebal !== undefined && saved.rebal !== null)
    $('rebalSel').value = String(saved.rebal);
  if (typeof saved.auto === 'boolean') $('autoEquity').checked = saved.auto;
  syncFundDates();
  fundSettingsChanged();
}
// 带数据口径的导出：JSON 里同时带结果与复现它所需的一切输入
// （窗口、模型清单、超参、重估模式与是否前缀稳定），拿到文件的人
// 可以判断这份结果在什么口径下成立。
function exportResult() {
  if (!S.result) { showAlert('还没有可导出的分析结果。'); return; }
  const r = S.result;
  const m = r.meta || {};
  const payload = {
    tool: 'fund-index-lens',
    exported_at: new Date().toISOString(),
    fund: {code: r.code, name: m.fund_name || m.name || r.code},
    data_provenance: {
      window: {start: m.start, end: m.end,
               requested: m.window_requested || null,
               requested_end: m.window_requested_end || null},
      models: m.models, params: m.params,
      best_model: m.best_model,
      rebal: {mode: m.rebal_mode, max_rebal: m.max_rebal,
              prefix_stable: m.prefix_stable, n_rebal: m.n_rebal,
              window_days: m.window, refit_days: m.refit},
      auto_equity: m.auto_equity, equity_ratio: m.equity_ratio,
      n_days: m.n_days,
      from_cache: m.from_cache || false,
      registration: m.registration || null,
      // C3：导出的结论必须自带分层状态与有效样本数，复算时不必回看页面
      status_layers: r.status_layers || null,
      effective_samples: {
        oos_n: (r.completeness && r.completeness.sections
                && r.completeness.sections.models) || null,
        models: Object.fromEntries(Object.entries(r.models || {}).map(([k, v]) => [k, {
          assessment: (v.assessment || {}).status || null,
          evidence_state: (v.assessment || {}).evidence_state || null,
          oos_n: (v.assessment || {}).oos_n ?? null,
        }])),
      },
      versions: {cache_version: (m.cache_version || null),
                 data_basis: m.data_basis || null, nav_basis: m.nav_basis || null,
                 nav_data_version: m.nav_data_version || null},
    },
    result: r,
    ...(S.holdings ? {holdings: S.holdings} : {}),
  };
  downloadJson(payload, `research_${r.code}_${String(m.end || 'latest').replace(/-/g, '')}.json`);
  showAlert('已导出本次结果与数据口径（JSON）。');
}

function downloadJson(payload, filename) {
  const blob = new Blob([JSON.stringify(payload, null, 1)],
                        {type: 'application/json'});
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

// ==================================================================== 初始化
(async function init() {
  const state = $('catalogState'), retry = $('btnRetryCatalog');
  try {
    if (state) state.textContent = '正在读取名录…';
    if (retry) retry.hidden = true;
    S.cat = await api(API + '/catalog');
    if (state) state.textContent = '';
  } catch (e) {
    if (state) state.textContent = '名录读取失败';
    if (retry) { retry.hidden = false; retry.onclick = () => location.reload(); }
    showAlert('无法连接后端：' + e.message + '；可点击「重试加载名录」重新加载。');
    return;
  }
  // 基金侧图表容器统一声明为图像；label 取所在面板标题，缺失时回退到 id。
  // 市场侧图表在 HTML 里已带 role/aria-label，:not([role]) 不会重复覆盖。
  document.querySelectorAll('.chart:not([role])').forEach(box => {
    box.setAttribute('role', 'img');
    if (!box.getAttribute('aria-label')) {
      const heading = box.closest('.panel')?.querySelector('h3, h4');
      box.setAttribute('aria-label', (heading?.textContent || box.id || '分析图表').trim());
    }
  });
  // P2-36：声明文案与位置由后端配置；失败时保留页面内置默认文案
  try {
    const d = await api(API + '/disclosure');
    const banner = $('disclosureBanner');
    if (banner && d.text) {
      banner.replaceChildren();
      const label = document.createElement('b');
      label.textContent = '数据与使用声明';
      banner.append(label, document.createTextNode('　' + d.text));
      if (d.position === 'footer') document.body.appendChild(banner);
    }
  } catch (e) { /* 不影响主流程 */ }
  // 示例基金
  const sel = $('presetSel');
  S.cat.known_funds.forEach(f => {
    const o = document.createElement('option');
    o.value = f.code; o.textContent = `${f.code} ${f.name}`;
    sel.appendChild(o);
  });
  const chips = $('emptyChips');
  S.cat.known_funds.slice(0, 4).forEach(f => {
    const c = document.createElement('button');
    c.type = 'button'; c.className = 'market-example';
    const name = document.createElement('strong'); name.textContent = f.name;
    const code = document.createElement('span'); code.textContent = f.code;
    c.append(name, code);
    c.onclick = () => { $('codeInput').value = f.code; run(f.code); };
    chips.appendChild(c);
  });
  renderModelPicker();
  $('rebalSel').onchange = fundSettingsChanged;
  $('autoEquity').onchange = fundSettingsChanged;
  // 改分析窗口同样要刷新提示，否则"本次将跑…近 N 年"会停在旧值
  $('windowSel').onchange = () => {
    syncFundDates(); fundSettingsChanged();
  };
  for (const id of ['fundStart', 'fundEnd']) $(id).onchange = () => {
    $('windowSel').value = 'custom'; fundSettingsChanged();
  };
  syncFundDates();
  $('fundFilters').onsubmit = event => {
    event.preventDefault();
    run($('codeInput').value.trim() || S.result?.code || '');
  };

  $('searchForm').onsubmit = e => {
    e.preventDefault();
    const c = $('codeInput').value.trim();
    if (window.MarketApp && MarketApp.kind !== 'fund') { MarketApp.submit(c); return; }
    if (!/^\d{6}$/.test(c)) { showAlert('请输入 6 位数字基金代码，例如 110022'); return; }
    run(c);
  };
  sel.onchange = e => {
    if (!e.target.value) return;
    $('codeInput').value = e.target.value;
    if (window.MarketApp && MarketApp.kind !== 'fund') MarketApp.submit(e.target.value);
    else run(e.target.value);
  };

  // 自选与页面恢复（本地持久化）
  pruneWatchlist();
  renderWatchlist();
  $('btnWatch').onclick = toggleWatchlist;
  $('watchSel').onchange = e => {
    const code = e.target.value;
    if (!code) return;
    $('codeInput').value = code;
    if (window.MarketApp && MarketApp.kind !== 'fund') MarketApp.submit(code);
    else run(code);
    e.target.value = '';            // 复位，便于下次从同一入口选择
  };
  $('btnExport').onclick = exportResult;
  restoreLastRun();

  $('btnRefresh').onclick = () => S.result && run(S.result.code, { refresh: true });
  $('btnCancelJob').onclick = cancelActiveJob;
  $('btnReLearn').onclick = () => S.result && run(S.result.code, { force: true });
  $('btnSaveSel').onclick = () => {
    if (!S.sel) return;
    S.best = S.sel;
    S.bestIsRecommended = true;   // 用户手动指定，视为显式选择
    renderHead(); renderModelStrip(); renderRank();
    showAlert(`已把「${S.result.models[S.sel].name}」设为最佳模型基准。`);
  };
  // 滚动窗口改动 → 只重算相关性区块（/api/corr），不必重跑拟合。
  // 改之前它只是改了个本地变量、本地重绘，后端根本不知道，是个死控件。
  $('rollWin').onchange = e => updateCorrelation(+e.target.value || 120);
  $('btnApplyParams').onclick = applyParams;
  $('btnResetParams').onclick = () => {
    if (S.sel) delete S.params[S.sel];
    renderTuner();
  };

  initBacktestPicker();
  $('btRun').onclick = runBacktest;
  $('holdRun').onclick = runHoldings;
  if (window.MarketApp) MarketApp.init(S.cat, {
    request: api, alert: showAlert,
    fund: {invalidate: invalidateFund, hasResult: () => !!S.result, show: showFundResult, renderWatchlist},
  });
})();

// 模型勾选：预设按钮批量勾选，也可逐个自定义
function renderModelPicker() {
  const list = $('mpList');
  $('mpQuick').textContent = `快速 ${S.cat.quick_models.length} 个`;
  $('mpFull').textContent = `全部 ${S.cat.full_models.length} 个`;
  S.cat.models.forEach(m => {
    const lab = document.createElement('label');
    lab.className = 'mp-item';
    lab.title = m.desc;
    lab.innerHTML = `<input type="checkbox" data-k="${escapeHtml(m.key)}"> ${escapeHtml(m.name)}`;
    list.appendChild(lab);
  });
  $('mpQuick').onclick = () => applyPreset(S.cat.quick_models);
  $('mpFull').onclick = () => applyPreset(S.cat.full_models);
  list.querySelectorAll('input').forEach(cb => { cb.onchange = fundSettingsChanged; });
  applyPreset(S.cat.quick_models);
}
function applyPreset(keys) {
  $('mpList').querySelectorAll('input').forEach(cb => {
    cb.checked = keys.includes(cb.dataset.k);
  });
  fundSettingsChanged();
}
function selectedModels() {
  return [...$('mpList').querySelectorAll('input:checked')].map(cb => cb.dataset.k);
}
function selectedAuto() {
  return $('autoEquity').checked;
}
function selectedRebal() {
  const v = +$('rebalSel').value;
  return v === 0 ? 0 : v;      // 0 表示不抽稀
}
// ---- 分析窗口（2026-10-12）：默认近 5 年，下限 2 年
// 十年跨度会混入风格漂移与经理变更，拟合出的画像是历史平均，对当下没指导意义。
function selectedWindowYears() {
  return +$('windowSel').value;
}
function fundDate(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function windowStart(years, end = fundDate(new Date())) {
  const [year, month, day] = end.split('-').map(Number);
  const targetYear = year - years;
  const lastDay = new Date(targetYear, month, 0).getDate();
  return `${targetYear}-${String(month).padStart(2, '0')}-${String(Math.min(day, lastDay)).padStart(2, '0')}`;
}
function syncFundDates() {
  // 未来日期没有行情；原生 max 会被 controls.js 的 observer 同步到日历增强控件。
  const today = fundDate(new Date());
  $('fundStart').max = today; $('fundEnd').max = today;
  if ($('windowSel').value !== 'custom') {
    $('fundEnd').value = $('fundEnd').value || fundDate(new Date());
    $('fundStart').value = windowStart(selectedWindowYears(), $('fundEnd').value);
  }
  updateRunHint();
}
function selectedFundWindow() {
  const start = $('fundStart').value, end = $('fundEnd').value;
  const a = Date.parse(start + 'T00:00:00Z'), b = Date.parse(end + 'T00:00:00Z');
  if (!start || !end || !Number.isFinite(a) || !Number.isFinite(b)) throw Error('请选择有效的基金分析起止日期。');
  if (a >= b) throw Error('开始日期需早于结束日期。');
  if (b - a < 730 * 86400000) throw Error('基金分析区间至少需要 2 年，请调整起止日期。');
  return {start, end};
}
function fundSettingsChanged() {
  updateRunHint();
  updateFundStatus();
}
function updateFundStatus() {
  if (!S.result) { $('fundStatus').hidden = true; return; }
  const m = S.result.meta;
  const changed = $('fundStart').value !== (m.window_requested || m.start)
    || $('fundEnd').value !== (m.window_requested_end || fundDate(new Date()))
    || (Array.isArray(m.models) && JSON.stringify([...m.models].sort()) !== JSON.stringify(selectedModels().sort()))
    || (m.max_rebal != null && m.max_rebal !== selectedRebal())
    || (typeof m.auto_equity === 'boolean' && m.auto_equity !== selectedAuto());
  const messages = [];
  for (const [label, result] of [['分析结果', S.result], ['持仓拟合', S.holdings]]) {
    const completeness = result?.completeness || {};
    const status = result?.status || completeness.status;
    if (status === 'partial' || status === 'failed') {
      const missing = (completeness.missing || []).map(item => `${item.item || item.section}：${item.reason}`);
      messages.push([label + (status === 'partial' ? '部分可用' : '不可用'), ...missing].join(' · '));
    }
  }
  if (changed) messages.push('分析设置已更改，点击「应用区间」或「开始分析」更新结果；当前图表仍对应上次分析。');
  $('fundStatus').hidden = !messages.length;
  $('fundStatus').textContent = messages.join('。');
}
function updateRunHint() {
  const n = selectedModels().length;
  const rb = $('rebalSel').selectedOptions[0].textContent.split('·')[1].trim();
  $('runHint').textContent = `本次将跑 ${n} 个模型 · 重估点${rb}` +
    (selectedAuto() ? ' · 仓位自适应' : '') +
    ($('windowSel').value === 'custom' ? ' · 自定义区间' : ` · 分析窗口近 ${selectedWindowYears()} 年`);
}

// 标签页隐藏时暂停轮询，避免后台定时器的突发请求堆到后端。
// 由文件末尾的 visibilitychange 监听维护；前端回归用 vm 单函数切片求值，
// 该符号不在切片内，所以轮询里一律用 typeof 守卫。
let pagePaused = false;

let fundGeneration = 0;
let holdingsGeneration = 0;
let correlationGeneration = 0;
let activeJob = null;          // 当前正在轮询的任务，供"取消"按钮使用
let correlationJob = null;    // 相关性任务独立槽位，不能覆写 activeJob
let submitInFlight = false;   // 分析 POST 已发出、job_id 尚未落地的窗口
let pendingCancel = false;    // 该窗口内点击取消，拿到 job_id 后补发 cancel
// 轮询上限写在各自函数内部（前端回归用 vm 单函数求值，不共享模块常量）：
// 前 200 次快查，之后退避到 2s，总量约 35 分钟。
function setFundBusy(busy) {
  for (const id of ['runBtn', 'fundApply', 'btnRefresh', 'btnReLearn', 'btnApplyParams', 'btRun', 'holdRun', 'presetSel', 'watchSel']) $(id).disabled = busy;
  $('runBtn').setAttribute('aria-busy', String(busy));
  const cancel = $('btnCancelJob');
  if (cancel) cancel.hidden = !busy;
}
function invalidateFund() {
  fundGeneration++;
  correlationGeneration++;
  $('rollWin').value = String(S.rollWin);
  setFundBusy(false);
}
function showFundResult() {
  updateFundStatus();
  Object.values(S.charts).forEach(c => c.resize());
}
async function updateCorrelation(win) {
  const target = S.result;
  if (!target) return;
  // 窗口来自前端输入，必须在服务端契约范围内；非法/空值回退到默认 120。
  win = Math.min(500, Math.max(30, Number(win) || 120));
  $('rollWin').value = String(win);
  const token = ++correlationGeneration;
  const m = target.meta;
  const query = new URLSearchParams({code: target.code, win,
    start: m.window_requested || m.start});
  const end = ('window_requested_end' in m) ? m.window_requested_end : m.end;
  if (end) query.set('end', end);
  try {
    const r = await api(API + '/corr?' + query);
    if (token !== correlationGeneration || S.result !== target) return;
    if (r.correlation) {          // 暖缓存：请求内即时重算
      S.rollWin = win;
      target.correlation = r.correlation;
      renderCorr();
      return;
    }
    if (r.job_id) {               // 冷缓存：后端已提交队列任务（202）
      await pollCorrelation(r.job_id, win, target, token);
      return;
    }
    throw Error('意外的响应');
  } catch (error) {
    if (token === correlationGeneration && S.result === target) {
      $('rollWin').value = String(S.rollWin);
      showAlert('滚动相关重算失败：' + error.message);
    }
  }
}

// ==================================================================== 运行分析
async function run(code, opts = {}) {
  opts = opts || {};
  showAlert(null);
  // 重入保护：按钮虽被 setFundBusy 禁用，但 run() 还会被示例 chip / 下拉
  // onchange / 自选 onchange 等程序化路径调用；任务在跑时直接拒绝，避免
  // 同一基金被提交两次、后者覆盖前者的进度条。
  if (activeJob) { showAlert('已有分析任务在运行，请稍候或先取消。'); return; }
  if (!/^\d{6}$/.test(code)) { showAlert('请输入 6 位数字基金代码，例如 110022'); return; }
  const models = selectedModels();
  if (!models.length) { showAlert('请至少勾选一个模型'); return; }
  let requestedWindow;
  try { requestedWindow = selectedFundWindow(); }
  catch (error) { showAlert(error.message); return; }
  const token = ++fundGeneration;
  correlationGeneration++;
  pendingCancel = false;
  checkName(code, token);
  const params = JSON.parse(JSON.stringify(S.params));
  saveLastRun({code, start: requestedWindow.start, end: requestedWindow.end,
    models, rebal: selectedRebal(), auto: selectedAuto()});
  setFundBusy(true);
  $('progressWrap').hidden = false;
  setProgress('提交任务…', 0.01, '');
  submitInFlight = true;

  try {
    const body = {
      code, models,
      params,
      max_rebal: selectedRebal(),
      auto_equity: selectedAuto(),
      // ★ 分析窗口：默认近 5 年。必须显式传给后端 —— 结果缓存键里带窗口，
      //   不传的话改窗口会命中旧结果。
      start: requestedWindow.start,
      end: requestedWindow.end,
      refresh: !!opts.refresh,
    };
    // 强制重学：绕过结果缓存
    if (opts.force) body.refresh = true;
    const r = await api(API + '/analyze', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    submitInFlight = false;
    if (pendingCancel) {
      // POST 返回前点过取消：任务此时才刚创建，必须补发 cancel，且不能应用结果。
      pendingCancel = false;
      if (r && r.job_id) {
        try { await api(API + '/job/' + r.job_id + '/cancel', {method: 'POST'}); }
        catch (e) { /* 任务可能已结束，忽略 */ }
      }
      $('progressWrap').hidden = true;
      showAlert('已取消本次分析；任务创建后已自动取消。');
      return;
    }
    if (token !== fundGeneration) return;
    if (r.cached && r.result) {
      applyResult(r.result);
      $('progressWrap').hidden = true;
      return;
    }
    activeJob = r.job_id;
    await poll(r.job_id, token);
  } catch (e) {
    if (pendingCancel) pendingCancel = false;
    if (token !== fundGeneration) return;
    showAlert('分析失败：' + e.message);
    $('progressWrap').hidden = true;
  } finally {
    submitInFlight = false;
    if (token === fundGeneration) {
      activeJob = null;
      setFundBusy(false);
    }
  }
}

function setProgress(stage, pct, detail) {
  $('pStage').textContent = stage;
  $('pPct').textContent = Math.round((pct || 0) * 100) + '%';
  $('pFill').style.width = Math.max(2, (pct || 0) * 100) + '%';
  $('pDetail').textContent = detail || '';
}

async function poll(jid, token = fundGeneration) {
  const MAX_POLLS = 1200;   // 900ms × 200 + 2s × 1000 ≈ 35 分钟
  activeJob = jid;
  let attempts = 0;
  while (token === fundGeneration) {
    // 前 3 分钟 900ms 一查，之后放慢到 2s（长任务不必持续打满后端）
    await new Promise(r => setTimeout(r, attempts > 200 ? 2000 : 900));
    // 后台标签页暂停轮询；等待不消耗 MAX_POLLS 额度，恢复可见后继续查。
    while (typeof pagePaused !== 'undefined' && pagePaused) {
      await new Promise(r => setTimeout(r, 1000));
      if (token !== fundGeneration) return;
    }
    if (token !== fundGeneration) return;
    if (++attempts > MAX_POLLS) {
      $('progressWrap').hidden = true;
      showAlert('等待超时（约 35 分钟）。任务可能仍在后台运行，可点"刷新数据"或稍后重新分析。');
      return;
    }
    let j;
    // 单次查询失败不直接放弃：网络抖动/后端重启时重试几次，避免长任务跑到
    // 一半因为一次 502 就前功尽弃。连续失败超 3 次才报错退出。
    let qerr = null;
    for (let t = 0; t < 3; t++) {
      try { j = await api(API + '/job/' + jid); qerr = null; break; }
      catch (e) { qerr = e; await new Promise(r => setTimeout(r, 1500)); }
    }
    if (qerr) {
      if (token !== fundGeneration) return;
      showAlert('任务查询失败：' + qerr.message);
      $('progressWrap').hidden = true; return;
    }
    if (token !== fundGeneration) return;
    setProgress(j.stage, j.progress, j.detail);
    if (j.status === 'done') {
      const r = await api(API + '/result/' + jid);
      if (token !== fundGeneration) return;
      $('progressWrap').hidden = true;
      applyResult(r.result);
      return;
    }
    if (j.status === 'error') {
      $('progressWrap').hidden = true;
      showAlert('分析失败：' + j.error);
      return;
    }
  }
}

// /api/corr 冷缓存返回 202 + job_id（P1-13）：数据抓取与相关重算都在任务
// 队列里（可取消、占名额）。这里独立轮询到完成后把结果写回当前目标；
// 节流与上限与 poll() 相同，代次令牌用 correlationGeneration（随切换基金/
// 新结果失效），不能复用 fundGeneration —— 两条轮询的生命周期不同。
async function pollCorrelation(jid, win, target, token) {
  const MAX_POLLS = 1200;   // 900ms × 200 + 2s × 1000 ≈ 35 分钟
  if (typeof correlationJob !== 'undefined') correlationJob = jid;
  showAlert('数据尚未预热，已提交后台重算任务；完成后本页会自动更新。');
  try {
    for (let attempts = 0; attempts < MAX_POLLS; attempts++) {
      await new Promise(r => setTimeout(r, attempts > 200 ? 2000 : 900));
      while (typeof pagePaused !== 'undefined' && pagePaused) {
        await new Promise(r => setTimeout(r, 1000));
        if (token !== correlationGeneration || S.result !== target) return;
      }
      if (token !== correlationGeneration || S.result !== target) return;
      // 与基金分析轮询一致：单次网络抖动有限退避，不直接作废长任务。
      let j = null, qerr = null;
      for (let t = 0; t < 3; t++) {
        try { j = await api(API + '/job/' + jid); qerr = null; break; }
        catch (e) { qerr = e; await new Promise(r => setTimeout(r, 1500)); }
      }
      if (qerr) throw Error('任务查询失败：' + qerr.message);
      if (token !== correlationGeneration || S.result !== target) return;
      if (j.status === 'done') {
        const r = await api(API + '/result/' + jid);
        if (token !== correlationGeneration || S.result !== target) return;
        S.rollWin = win;
        target.correlation = r.result.correlation;
        renderCorr();
        showAlert(null);
        return;
      }
      if (j.status === 'error') throw Error(j.error || '后台任务失败');
    }
    throw Error('等待超时（约 35 分钟）。任务可能仍在后台运行，稍后调整窗口会立即命中已预热的数据。');
  } finally {
    if (typeof correlationJob !== 'undefined' && correlationJob === jid)
      correlationJob = null;
  }
}

async function cancelActiveJob() {
  const corr = typeof correlationJob !== 'undefined' ? correlationJob : null;
  const jids = [...new Set([activeJob, corr].filter(Boolean))];
  const submitting = typeof submitInFlight !== 'undefined' && submitInFlight;
  activeJob = null;
  if (typeof correlationJob !== 'undefined') correlationJob = null;
  if (!jids.length && submitting && typeof pendingCancel !== 'undefined')
    pendingCancel = true;
  for (const jid of jids) {
    try { await api(API + '/job/' + jid + '/cancel', { method: 'POST' }); }
    catch (e) { /* 任务可能刚好结束，忽略 */ }
  }
  // 递增代次让所有在途轮询立即退出，并隐藏进度条
  invalidateFund();
  $('progressWrap').hidden = true;
  showAlert(jids.length ? '已取消当前任务；后端收尾完成后结果会被丢弃。'
    : submitting ? '提交中，任务创建后将自动取消。' : '没有正在运行的任务。');
}

// 结果字段兜底：后端在不同降级路径下会省略部分集合（rank / correlation /
// nav / matrix 等）。统一补成空集合，渲染函数就不必各自猜"字段在不在"。
function normalizeResult(res) {
  const r = Object.assign({}, res || {});
  const meta = Object.assign({}, r.meta);
  const nav = Object.assign({}, r.nav);
  const corr = Object.assign({}, r.correlation);
  r.meta = meta;
  r.models = r.models || {};
  r.rank = Array.isArray(r.rank) ? r.rank : [];
  meta.models = Array.isArray(meta.models) ? meta.models : Object.keys(r.models);
  r.nav = nav;
  nav.stats = Object.assign({}, nav.stats);
  nav.dates = Array.isArray(nav.dates) ? nav.dates : [];
  nav.nav = Array.isArray(nav.nav) ? nav.nav : [];
  r.correlation = corr;
  corr.top = Array.isArray(corr.top) ? corr.top : [];
  corr.layers = Array.isArray(corr.layers) ? corr.layers : [];
  corr.drift = Array.isArray(corr.drift) ? corr.drift : [];
  corr.matrix = Object.assign({rows: [], cols: [], values: []}, corr.matrix);
  corr.matrix.rows = Array.isArray(corr.matrix.rows) ? corr.matrix.rows : [];
  corr.matrix.cols = Array.isArray(corr.matrix.cols) ? corr.matrix.cols : [];
  corr.matrix.values = Array.isArray(corr.matrix.values) ? corr.matrix.values : [];
  return r;
}

function clearResultCharts() {
  // 渲染前拆掉上一次的 echarts 实例并清空画布：中途抛错时不会留下旧曲线
  // 与新头部拼在一起的"混合页"。只动 #main（基金结果区），不碰市场页图表。
  Object.values(S.charts || {}).forEach(c => {
    try { if (c && !c.isDisposed()) c.dispose(); } catch (e) { /* 实例已损坏 */ }
  });
  S.charts = {};
  if (typeof document === 'undefined') return;
  document.querySelectorAll('#main .chart').forEach(box => {
    box.replaceChildren();
    box.removeAttribute('_echarts_instance_');
  });
}

function applyResult(res) {
  const previous = S.result;
  correlationGeneration++;
  holdingsGeneration++;
  S.holdings = null;
  S.btManual = false;
  $('btOut').hidden = true;
  $('holdOut').hidden = true;
  $('holdMsg').textContent = '';
  const visible = !window.MarketApp || MarketApp.kind === 'fund';
  clearResultCharts();
  // 先隐藏结果区：任何一处渲染抛错，用户看到的都是"错误提示 + 空状态"，
  // 而不是一半新数据、一半上一次的图表。
  $('main').hidden = true;
  $('empty').hidden = false;
  try {
    const r = normalizeResult(res);
    S.result = r;
    S.params = JSON.parse(JSON.stringify(r.meta.params || {}));
    S.rollWin = r.correlation.roll_window || 120;
    $('rollWin').value = String(S.rollWin);
    // ★ best_model 可能指向本次**没有产出**的模型（重学后模型集合变化、或命中
    //   旧结果缓存）。旧写法直接赋给 S.sel，下面所有渲染都只命中 `!m` 分支静默
    //   退出，详情区继续显示上一次的数字，看起来像本次结果。
    const present = Object.keys(r.models).filter(k => r.models[k]);
    // 后端只在通过评估门禁时给出 best_model；为方便查看仍可回退到第一个模型，
    // 但此时不能再挂"区间最优"徽标。
    S.bestIsRecommended = !!(r.meta.best_model && r.models[r.meta.best_model]);
    S.best = S.bestIsRecommended ? r.meta.best_model : (present[0] || null);
    S.sel = S.best;
    updateFundStatus();
    renderHead();
    renderWatchlist();             // ☆/★ 需跟随当前基金刷新
    renderInsights();
    renderValNote();
    renderDrift();
    renderModelStrip();
    renderRank();
    renderSelected();
    renderNav();
    renderFundForecast();
    renderCorr();
    syncBacktestDefaults();
  } catch (error) {
    S.result = previous || null;
    updateFundStatus();
    clearResultCharts();
    $('main').hidden = true;
    $('empty').hidden = false;
    showAlert('本次结果结构不完整，已隐藏不完整的页面：' + error.message + '。请重试或重新分析。');
    return;
  }
  $('empty').hidden = true;
  $('main').hidden = !visible;
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// ==================================================================== 头部
function renderHead() {
  const r = S.result, st = r.nav.stats;
  $('fundName').textContent = `${r.name}（${r.code}）`;
  const m = r.meta;
  $('fundMeta').textContent =
    `${st.start} ~ ${st.end} · ${st.n_days} 交易日 · 候选指数 ` +
    `${m.n_assets}${(m.n_assets_expected && m.n_assets_expected !== m.n_assets) ? '/' + m.n_assets_expected : ''} 个 · ` +
    `窗口 ${m.window} 日 / 重估 ${m.refit} 日 · 用时 ${m.elapsed}s` +
    (m.window_years ? ` · 分析窗口 ${m.window_years} 年` : '') +
    (m.from_cache ? ' · 缓存' : '') +
    (m.data_basis ? ' · ' + m.data_basis : '');
  const registration = m.registration || {};
  if (registration.status) {
    const badge = document.createElement('span');
    badge.className = registration.status === 'recorded' ? 'meta-note' : 'meta-warn';
    badge.textContent = ' · ' + registrationText(registration);
    badge.title = registration.detail || '';
    $('fundMeta').appendChild(badge);
  }
  // 价格覆盖降级透传：后端 align_prices 剔除/截断过数据时，别让用户以为
  // 用的是完整候选池。用 textContent/title，不拼 innerHTML。
  const dataWarns = m.data_warnings || [];
  const quality = m.data_quality || {};
  if (dataWarns.length || (quality.status && quality.status !== 'ok')) {
    const badge = document.createElement('span');
    badge.className = 'meta-warn';
    const status = quality.status && quality.status !== 'ok' ? quality.status : '';
    badge.textContent = ` · ⚠ 数据质量${status ? ' ' + status : ''} ${dataWarns.length} 项`;
    badge.title = (quality.reasons && quality.reasons.length
      ? quality.reasons : dataWarns).join('\n');
    $('fundMeta').appendChild(badge);
  }
  const comp = r.completeness || {};
  if (comp.status && comp.status !== 'ok') {
    const cbadge = document.createElement('span');
    cbadge.className = 'meta-warn';
    cbadge.textContent = ` · ⚠ 结果${comp.status === 'failed' ? '失败' : '部分完成'}` +
      `${(comp.missing || []).length ? ' ' + comp.missing.length + ' 项' : ''}`;
    cbadge.title = (comp.reasons || []).join('\n') || '完整性信息缺失';
    $('fundMeta').appendChild(cbadge);
  }
  // C3：计算/数据/证据/入账各说各的，别用一个 status 混指
  const layers = r.status_layers || {};
  if (layers.summary) {
    const lbadge = document.createElement('span');
    lbadge.className = layers.summary.status === 'ok' ? 'meta-note' : 'meta-warn';
    const names = {computation: '计算', data_quality: '数据',
      assessment: '证据', registration: '入账', execution: '成交'};
    lbadge.textContent = ' · ' + Object.keys(names)
      .filter(k => layers[k])
      .map(k => `${names[k]} ${layers[k]}`).join(' · ');
    lbadge.title = (layers.note || '') +
      ((layers.summary.reasons || []).length ? '\n' + layers.summary.reasons.join('\n') : '');
    $('fundMeta').appendChild(lbadge);
  }

  const bm = r.models[S.best];
  const kpi = [
    { lb: mh('latest_nav', '最新累计净值'), vl: fmtNum(st.latest, 4),
      sb: `${mh('total_return', '累计')} ${fmtPctSign(st.total_return)}` },
    { lb: mh('ann_return', '年化收益'), vl: fmtPctSign(st.ann_return, 1),
      sb: `${mh('ann_vol', '年化波动')} ${fmtPct(st.ann_vol, 1)}` },
    { lb: mh('max_dd', '最大回撤'), vl: fmtPct(st.max_drawdown, 1),
      sb: `${mh('vol60', '当前 60日波动')} ${fmtPct(st.current_vol60, 1)}`, cls: 'bad' },
    { lb: '拟合模型', vl: bm ? escapeHtml(bm.name.slice(0, 8)) : '—',
      sb: bm ? `${mh('oos_r2', '样本外R²')} ${fmtNum(bm.metrics.oos_r2, 3)}` : '', cls: 'good' },
    { lb: mh('oos_te', '跟踪误差'), vl: bm ? fmtPct(bm.metrics.oos_te, 1) : '—',
      sb: bm ? `${mh('win', '方向一致')} ${fmtPct(bm.metrics.win, 1)}` : '' },
  ];
  $('kpis').innerHTML = kpi.map(k => `
    <div class="kpi ${k.cls || ''}">
      <div class="lb">${k.lb}</div><div class="vl">${k.vl}</div>
      <div class="sb">${k.sb || ''}</div>
    </div>`).join('');
}

function valuationText(v) {
  if (!v || !v.degraded) return '';
  if (v.available === false) {
    return `估值通道不可用${v.reason ? `（${v.reason}）` : ''}，` +
      '已从融合权重中剔除，其余通道按权重重归一；页面不显示中性估值。';
  }
  const assets = (v.fallback_assets || []).slice(0, 6)
    .map(a => `${a.name}(${a.code}, ${((a.weight || 0) * 100).toFixed(1)}%)`).join('、');
  const cov = v.coverage != null
    ? `真实 PE 覆盖率 ${(v.coverage * 100).toFixed(0)}%` : 'PE 覆盖率未知';
  return `${v.note || '部分资产使用宽基兜底'}；${cov}` +
    (assets ? `；兜底资产：${assets}` : '') +
    (v.reason ? `（${v.reason}）` : '');
}

function renderValNote() {
  const el = $('valNote');
  if (!el) return;
  const txt = valuationText(S.result && S.result.valuation);
  el.hidden = !txt;
  el.textContent = txt;
}

function renderInsights() {
  const ins = S.result.insights || {};
  const order = [
    ['penetration', 'good', '✓ 风格穿透成立'],
    ['evidence', 'info', '≡ 证据覆盖'],
    ['exposure_gap', 'warn', '⚠ 仓位假设检验'],
    ['overfit', 'warn', '⚠ 过拟合检查'],
    ['drift', 'warn', '◎ 风格漂移'],
    ['exposure_fix', 'info', '≡ 如何解读低 R²'],
    ['te_spread', 'info', '≡ 模型差异'],
    ['coverage', 'info', '≡ 候选池'],
    ['trend', 'info', '≡ 近期动量'],
  ];
  $('insights').innerHTML = order.filter(([k]) => ins[k]).map(([k, cls, hd]) => {
    const it = ins[k];
    const insufficient = k === 'penetration' && it.ok === false;
    const realCls = (it.warn || insufficient) ? (k === 'overfit' || k === 'drift' ||
                                k === 'exposure_gap' || insufficient ? 'warn' : 'info') : cls;
    const title = insufficient ? '⚠ 风格穿透（证据不足）' : hd;
    return `<div class="card ${realCls}">
      <div class="hd">${title}</div><div class="bd">${it.text}</div></div>`;
  }).join('');
}

// ==================================================================== 风格漂移（权重层面）
// 与上面 insights.drift（**相关性**层面）互补：这里看的是拟合权重的结构变化。
// 之所以要单独看权重：经理变更数据取不到（免费源只有现任、无任职日期），
// 而"风格是否变了"才是真正影响画像可用性的事 —— 换了人风格不一定变，
// 没换人风格也可能漂。
function renderDrift() {
  const el = $('driftCard');
  if (!el) return;
  const d = S.result.style_drift;
  if (!d || !d.ok) { el.innerHTML = ''; return; }

  const cls = d.stable ? 'info' : 'warn';
  const hd = d.stable ? '✓ 风格稳定（拟合权重层面）'
                      : '⚠ 风格漂移（拟合权重层面）';
  const esc = escapeHtml;
  const cps = (d.change_points || []).slice(0, 3).map(c =>
    `<li>${esc(c['日期'])}：${esc(c['主要变动'])}（L1 ${(+c['变化幅度']).toFixed(2)}，z=${esc(c['z值'])}）</li>`
  ).join('');
  const yrs = Object.keys(d.yearly_top || {}).map(y =>
    `<li>${esc(y)}：` + (d.yearly_top[y] || []).map(t =>
      `${esc(t['名称'])} ${(t['权重'] * 100).toFixed(1)}%`).join('、') + `</li>`
  ).join('');
  const ht = d.half_top || {};
  const half = (ht['前半'] && ht['后半']) ? `
    <div>前半（${esc(ht['前半']['区间'])}）：${(ht['前半']['主要持仓'] || [])
      .map(t => `${esc(t['名称'])} ${(t['权重'] * 100).toFixed(1)}%`).join('、')}
    <br/>后半（${esc(ht['后半']['区间'])}）：${(ht['后半']['主要持仓'] || [])
      .map(t => `${esc(t['名称'])} ${(t['权重'] * 100).toFixed(1)}%`).join('、')}</div>` : '';

  el.innerHTML = `<div class="card ${cls}">
    <div class="hd">${hd} · ${esc(d.model_name || d.model || '')} · ${esc(d.span || '')}</div>
    <div class="bd">${esc(d.verdict || '')}
      ${cps ? `<div style="margin-top:6px"><b>结构突变：</b><ul>${cps}</ul></div>` : ''}
      ${half}
      ${yrs ? `<details style="margin-top:6px"><summary>分年度主要持仓</summary><ul>${yrs}</ul></details>` : ''}
      ${d.corr_note ? `<div style="margin-top:6px">${esc(d.corr_note)}</div>` : ''}
    </div></div>`;
}

// ==================================================================== 模型条
function renderModelStrip() {
  const r = S.result;
  const keys = r.meta.models;
  $('modelStrip').innerHTML = keys.map(k => {
    const m = r.models[k]; if (!m) return '';
    const err = m.metrics.oos_r2 === null;
    return `<div class="mcard ${k === S.sel ? 'sel' : ''}" data-k="${escapeHtml(k)}" tabindex="0" role="button" aria-pressed="${k === S.sel}">
      ${(k === S.best && S.bestIsRecommended) ? '<span class="best">区间最优</span>' : ''}
      <div class="nm">${escapeHtml(m.name)}</div>
      <div class="r2" style="color:${err ? 'var(--bad)' : 'var(--fg)'}">
        ${err ? '失败' : fmtNum(m.metrics.oos_r2, 3)}</div>
      <div class="sub">TE ${err ? '—' : fmtPct(m.metrics.oos_te, 1)} · ${
        m.interpretable ? '可解释' : '黑箱'}</div>
    </div>`;
  }).join('');
  [...$('modelStrip').children].forEach(c => {
    c.onclick = () => { S.sel = c.dataset.k; renderModelStrip(); renderRank(); renderSelected(); };
    c.onkeydown = e => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); c.click(); }
    };
  });
}

// ==================================================================== 排名表
function renderRank() {
  const r = S.result;
  const rows = r.rank;
  // ★ 负 R² 必须进入归一化基准（P0-05 / N-02）：
  //   旧写法 Math.max(0, r2) 让负值的条形宽度归零，视觉上与"恰好为 0"无法区分，
  //   等于把彻底失败的模型显示成"平庸但可用"的模型。
  const r2vals = rows.map(x => x['样本外R²'])
    .filter(v => v !== null && v !== undefined && !isNaN(v));
  const maxAbsR2 = Math.max(...r2vals.map(v => Math.abs(v)), 0.0001);
  const head = ['模型', '流派', mh('interpretable', '可解释'),
    mh('oos_r2', '样本外 R²'), mh('oos_te', '年化 TE'), mh('fit_r2', '窗口内 R²'),
    mh('gap', '训练/样本外差'), mh('win', '方向一致'), mh('beta', '隐含仓位'),
    mh('elapsed', '耗时(s)')];
  const html = `<thead><tr>${head.map((h, i) =>
    `<th class="${i < 3 ? 'l' : ''}">${h}</th>`).join('')}</tr></thead><tbody>` +
    rows.map(x => {
      const k = x.key, m = r.models[k] || {};
      const r2 = x['样本外R²'];
      const noR2 = (r2 === null || r2 === undefined || isNaN(r2));
      const neg = !noR2 && r2 < 0;
      // NaN / 缺失不得当 0：旧写法 `?? 0` 会把"没有数据"显示成"差距可控"
      const hasGap = !noR2 && x['窗口内R²'] !== null && x['窗口内R²'] !== undefined
                     && !isNaN(x['窗口内R²']);
      const gap = hasGap ? (x['窗口内R²'] - r2) : null;
      const bt = x['隐含仓位'];
      const w = noR2 ? 0 : Math.abs(r2) / maxAbsR2 * 100;
      const eq = S.cat?.rbsa?.equity_ratio ?? 0.9;
      // ★ 去掉 Math.abs(beta)：负 beta 意味着合成基准与基金方向相反，
      //   比"仓位偏低"严重得多；旧写法把它当成"接近 0"而不告警。
      const bLow = bt !== null && bt !== undefined && !isNaN(bt)
                   && (bt < eq * 0.7 || bt < 0);
      const r2col = noR2 ? 'var(--fg3)' : (neg ? 'var(--bad)' : 'var(--fg)');
      return `<tr class="clickable ${k === S.sel ? 'sel' : ''}" data-k="${escapeHtml(k)}" tabindex="0" aria-selected="${k === S.sel}">
        <td class="l">${escapeHtml(x['模型'])} ${(k === S.best && S.bestIsRecommended) ? '<span class="tag">区间最优</span>' : ''}</td>
        <td class="l">${escapeHtml(x['流派'])}</td>
        <td class="l">${escapeHtml(x['可解释'])}</td>
        <td class="bar-cell" ${noR2 ? 'title="R² 未定义（窗口内目标无变异）"' :
          neg ? 'title="负 R²：模型连常数基准都不如"' : ''}>${noR2 ? '—' :
          `<div class="bg" style="right:14px;width:${w}%;` +
          `background:${neg ? 'var(--bad)' : 'var(--ok)'};` +
          `opacity:${neg ? 0.5 : 1}"></div>` +
          `<span style="color:${r2col}">${fmtNum(r2, 4)}</span>`}</td>
        <td>${fmtPct(x['样本外TE'], 1)}</td>
        <td>${fmtNum(x['窗口内R²'], 4)}</td>
        <td style="color:${gap === null ? 'var(--fg3)' : (gap > 0.08 ? 'var(--warn)' : 'var(--fg3)')}">${gap === null ? '—' : fmtSign(gap, 3)}</td>
        <td>${fmtPct(x['方向一致率'], 1)}</td>
        <td style="color:${bLow ? 'var(--warn)' : 'var(--fg2)'}" ${bt !== null && bt < 0 ? 'title="负 beta：合成基准与基金方向相反"' : ''}>${fmtPct(bt, 0)}</td>
        <td>${fmtNum(x['耗时'], 1)}</td>
      </tr>`;
    }).join('') + '</tbody>';
  $('rankTable').innerHTML = html;
  [...$('rankTable').querySelectorAll('tr.clickable')].forEach(tr => {
    tr.onclick = () => { S.sel = tr.dataset.k; renderModelStrip(); renderRank(); renderSelected(); };
    tr.onkeydown = e => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); tr.click(); }
    };
  });

  // 排序解读：无排名数据时不能对 undefined 取列，否则整个结果渲染中断。
  const best = rows[0], worst = rows[rows.length - 1];
  if (!best || !worst) {
    $('rankNote').textContent = '本次结果没有可用的模型排名数据。';
    return;
  }
  const gap = (best['样本外R²'] ?? 0) - (worst['样本外R²'] ?? 0);
  const incomplete = rows.filter(x => ['不足', '失败'].includes(x['评估状态'])).length;
  const noReco = !(S.result && S.result.meta && S.result.meta.best_model);
  const basis = (S.result && S.result.meta && S.result.meta.ranking_basis) || '样本外 R²';
  const bestLabel = noReco ? 'R² 最高（不可推荐）' : '最佳';
  $('rankNote').innerHTML =
    `排名按<b>${escapeHtml(basis)}</b> 降序——即"用上一窗口拟合好的模型去预测下一段"的表现
     ${basis === '共同OOS R²' ? '（仅取各模型共同可评分的日期，避免空档长度不同造成不可比）' : ''}。
     ${bestLabel}：<b style="color:var(--fg)">${escapeHtml(best['模型'])}（${fmtNum(best['样本外R²'], 3)}）</b>，
     最弱：${escapeHtml(worst['模型'])}（${fmtNum(worst['样本外R²'], 3)}），跨度 ${fmtNum(gap, 3)}。
     注意"窗口内 R²"高只代表训练集拟合得好，
     <b>任何模型若训练/样本外差 &gt; 0.08，都说明它只是在背历史，不能用来外推</b>。`
    + (noReco
      ? `<br/><b>本次没有模型通过推荐门禁（覆盖/降级/因果面板任一不合格），
         "R² 最高"仅是诊断，不能当作推荐。</b>`
      : '')
    + (incomplete
      ? `<br/>本次有 ${incomplete} 个模型的样本外评估不足或失败，原因见各模型详情。`
      : '')
    + ((S.result && S.result.status_layers && S.result.status_layers.assessment === 'insufficient')
      ? `<br/><b>证据层为"评估不足"：样本量不够下结论，本页不显示"最佳/更可靠"类推荐措辞。</b>`
      : '');
}

// ==================================================================== 选中模型详情
function renderSelected() {
  const models = (S.result && S.result.models) || {};
  const k = S.sel;
  const m = k ? models[k] : null;
  const assessmentEl = $('selAssessment');
  assessmentEl.hidden = true;
  if (!m) {
    // ★ 不静默：没有可渲染的模型时，详情区必须说清"本次没有结果"还是
    //   "选中的模型已不存在"，否则会留着上一次的数字，读起来像本次结果。
    $('selName').textContent = '无模型详情';
    $('selFamily').textContent = '—';
    $('selInterp').textContent = '';
    $('selInterp').style.color = '';
    $('selTime').textContent = '';
    $('selDesc').textContent = k
      ? `选中的模型「${k}」不在本次结果里（可能已重学或换过基金），请在上方模型条里另选一个。`
      : '本次结果没有可用模型：窗口内可能所有模型都未产出有效结果，请换窗口或重跑分析。';
    $('selKpis').innerHTML = '';
    if ($('selNote')) $('selNote').hidden = true;
    return;
  }
  $('selName').textContent = m.name;
  $('selFamily').textContent = m.family;
  $('selInterp').textContent = m.interpretable ? '权重可解释' : '权重=重要性(不可当持仓)';
  $('selInterp').style.color = m.interpretable ? 'var(--ok)' : 'var(--warn)';
  $('selTime').textContent = `用时 ${fmtNum(m.metrics.elapsed, 1)}s`;
  $('selDesc').textContent = m.desc;
  const assessment = m.assessment;
  if (assessment && Object.hasOwn(assessment, 'oos_coverage')) {
    const status = {sufficient: '达到下限', insufficient: '不足', failed: '失败'};
    const range = assessment.oos_start && assessment.oos_end
      ? `${assessment.oos_start} 至 ${assessment.oos_end}` : '—';
    assessmentEl.textContent = [
      `样本外评估${assessment.evidence_label || status[assessment.status] || '未知'}`,
      `有限配对 ${assessment.oos_n ?? '—'} 日`,
      range,
      `有效重估 ${assessment.rebalance_count ?? '—'} 窗`,
      `覆盖率 ${fmtPct(assessment.oos_coverage, 1)}`,
      ...(assessment.reasons || []),
      // B2：共同 OOS 上与其他模型的差异必须给区间，跨 0 就不下结论
      ...(assessment.common_oos_uncertainty
        ? [(() => {
            const u = assessment.common_oos_uncertainty;
            if (u.distinguishable === true) {
              return `与参照模型（${u.reference}）差异区间不含 0：更贴合`;
            }
            if (u.distinguishable === false) {
              return `与参照模型（${u.reference}）差异区间不含 0：更差`;
            }
            return `与参照模型（${u.reference}）的差异区间跨 0 或未估出，不宣称优劣`;
          })()]
        : []),
    ].join(' · ');
    assessmentEl.hidden = false;
  }

  // ★ 缺失不得当 0：样本外 R² 失败（null）时若按 0 计算，gap≈窗口内 R²，
  //   会被判成"过拟合明显"，与排名表 hasGap 的口径冲突。
  const has = v => v !== null && v !== undefined && !isNaN(v);
  const gap = has(m.metrics.oos_r2) && has(m.metrics.fit_r2_mean)
    ? m.metrics.fit_r2_mean - m.metrics.oos_r2 : null;
  const beta = m.metrics.beta, vr = m.metrics.vol_ratio;
  const eq = S.cat?.rbsa?.equity_ratio ?? 0.9;
  // 负 beta 意味着合成基准与基金方向相反，必须单独提示（与排名表一致）
  const betaNeg = has(beta) && beta < 0;
  const betaLow = has(beta) && beta >= 0 && beta < eq * 0.7;
  const kpi = [
    { lb: mh('oos_r2', '样本外 R²'), vl: fmtNum(m.metrics.oos_r2, 4),
      sb: has(m.metrics.oos_r2) ? '排序依据' : '本模型未产出', cls: 'good' },
    { lb: mh('oos_te', '年化跟踪误差'), vl: fmtPct(m.metrics.oos_te, 1),
      sb: '越低越贴合' },
    { lb: mh('fit_r2', '窗口内 R²'), vl: fmtNum(m.metrics.fit_r2_mean, 4),
      sb: '训练集拟合度' },
    { lb: mh('gap', '训练−样本外'), vl: gap === null ? '—' : fmtSign(gap, 3),
      sb: gap === null ? '缺少样本外结果' : (gap > 0.08 ? '过拟合明显' : '差距可控'),
      cls: gap !== null && gap > 0.08 ? 'warn' : '' },
    { lb: mh('beta', '隐含股票仓位'), vl: fmtPct(beta, 0),
      sb: betaNeg ? '负 beta：基准与基金反向' : `${mh('vol_ratio', '基准波动/基金')} ${fmtNum(vr, 1)}×`,
      cls: betaNeg || betaLow ? 'warn' : '' },
    { lb: mh('win', '方向一致率'), vl: fmtPct(m.metrics.win, 1), sb: '涨跌方向命中' },
    { lb: mh('n_weights', '有效权重数'), vl: m.metrics.n_weights,
      sb: `更新于 ${escapeHtml(m.weights_last_date || '—')}` },
  ];
  $('selKpis').innerHTML = kpi.map(x => `
    <div class="kpi ${x.cls || ''}"><div class="lb">${x.lb}</div>
    <div class="vl">${x.vl}</div><div class="sb">${x.sb}</div></div>`).join('');

  // 仓位失配时给一句提示，避免用户误以为模型失效
  const noteEl = $('selNote');
  if (betaNeg) {
    noteEl.innerHTML = `<div class="lead bad" style="margin:0 0 14px">
      <b>警告：</b>该模型隐含仓位为 <b>${fmtPct(beta, 0)}（负值）</b>，
      意味着把基金当作"做空该组合"来解释——这在公募基金上不成立。
      该模型的 R²/残差不可用于判断风格，请换一个模型或检查数据区间。</div>`;
    noteEl.hidden = false;
  } else if (betaLow) {
    noteEl.innerHTML = `<div class="lead warn" style="margin:0 0 14px">
      <b>提示：</b>该基金隐含股票仓位仅 ${fmtPct(beta, 0)}，而合成基准按
      ${fmtPct(eq, 0)} 满仓构建（基准波动是基金的 ${fmtNum(vr, 1)} 倍）。
      这会系统性压低 R²——<b>低 R² 反映的是仓位差异，不是风格识别失败</b>。
      参见上方「仓位假设检验」。</div>`;
    noteEl.hidden = false;
  } else { noteEl.hidden = true; }

  renderTrendPanel();
  drawCurve(m); drawResid(m); drawWHist(m); drawWeights(m);
  renderTuner();
}

function chart(id, opt) {
  let c = S.charts[id];
  if (c && !c.isDisposed()) { c.setOption(opt, true); return c; }
  const el = $(id); if (!el) return null;
  c = echarts.init(el, null, { renderer: 'canvas' });
  c.setOption(opt);
  S.charts[id] = c;
  return c;
}
const AX = DARK_THEME ? {
  axisLine: { lineStyle: { color: '#2f3b4d' } },
  axisLabel: { color: '#6f7f96', fontSize: 10.5 },
  splitLine: { lineStyle: { color: 'rgba(35,45,59,.55)' } },
} : {
  axisLine: { lineStyle: { color: '#c2d0da' } },
  axisLabel: { color: '#718592', fontSize: 10.5 },
  splitLine: { lineStyle: { color: '#e4ebf0' } },
};
const TIP_BG = DARK_THEME ? '#1b2431' : '#ffffff';
const TIP_BORDER = DARK_THEME ? '#2f3b4d' : '#c2d0da';
const TIP_FG = DARK_THEME ? '#e6edf6' : '#17242d';
const HEAT = DARK_THEME ? ['#12b886', '#0f8f68', '#1b2431', '#c0392b', '#ef4a4a'] : ['#0f8a5f', '#8bbfa8', '#f4f7f9', '#e5a49e', '#d93025'];
const HEAT2 = DARK_THEME ? ['#12b886', '#1b2431', '#ef4a4a'] : ['#0f8a5f', '#f4f7f9', '#d93025'];
const HEAT_BG = DARK_THEME ? '#0d1117' : '#ffffff';
const HEAT_EMP = DARK_THEME ? '#e6edf6' : '#17242d';
const PAL = DARK_THEME
  ? ['#4a9eff', '#7c5cff', '#12b886', '#f0a020', '#ef4a4a', '#00c2d1', '#e857a6', '#8bc34a']
  : ['#1769aa', '#6f4bb5', '#0f8a5f', '#b8730a', '#d93025', '#007f8c', '#b53977', '#5d8a2e'];

// ============================================================ 趋势状态（描述性）
// ★ 定位：这是**形态描述**，不是买卖建议、不产出任何持仓含义。
//   本项目已用 14 只基金做样本外检验证明：日频方向信号无法超越「恒定仓位对照」
//   （RankIC 均值 −0.073，13/14 只为负，见 docs/研究方案.md E0~E4）。
//   这里只回答"合成基准现在长什么样"，不回答"该不该买"。
//
// ── 判定逻辑在 src/trend_state.py，本文件只负责画 ────────────────────
//   为什么不放在前端算：后端下发的曲线是**降采样**的（step = len//400，
//   实测约 4 天一个点）。在前端算"最近 10 日"实际是"10 个采样点 ≈ 40 个
//   交易日"，语义完全失真；而要前端拿到日频序列，curve 会从 67KB 涨到
//   ~335KB。改由后端在日频序列上算好、把状态压成每回看窗口一条字符串下发，
//   6 档 × 474 点 ≈ 2.8KB/模型 —— 便宜约 20 倍，且只有一份实现。
//   判据细节（高低点结构 + 拐头的四个附加条件）见该模块的 docstring。
//
// 编码：U 上升 / D 下降 / R 震荡 / u 拐头向上 / d 拐头向下 / . 样本不足
const TREND = {
  u: { label: '拐头向上', color: '#ff9a3c' },
  U: { label: '上升趋势', color: '#ef4a4a' },
  R: { label: '震荡',     color: '#8b98ab' },
  D: { label: '下降趋势', color: '#12b886' },
  d: { label: '拐头向下', color: '#2f9e8f' },
};
// 可选回看窗口。1~5 是"几天涨跌"，10/20 才勉强能读出短期趋势形态。
// 实测（4 只基金合成基准，2368 日）体制态（上升/下降/震荡）的平均段长：
//   N=5 → 3.4 天，N=10 → 5.3 天，N=20 → 7.4 天（p90 分别 8 / 13 / 19 天）
// 默认 10：均值约 5 个交易日，是一个交易周的量级。
const TREND_LEVELS = [1, 2, 3, 5, 10, 20];
const TREND_DEFAULT_N = 10;
const TURN_CODES = ['u', 'd'];

/**
 * 把后端下发的状态串压成连续段（画色带用）。
 * 编码：U 上升 / D 下降 / R 震荡 / u 拐头向上 / d 拐头向下 / . 样本不足
 */
function trendRuns(dates, codes) {
  const runs = [];
  let s = -1, cur = null;
  for (let i = 0; i < codes.length; i++) {
    const c = codes[i];
    if (!c || c === '.') {
      if (s >= 0) runs.push([s, i - 1, cur]);
      s = -1; cur = null; continue;
    }
    if (s < 0) { s = i; cur = c; }
    else if (c !== cur) { runs.push([s, i - 1, cur]); s = i; cur = c; }
  }
  if (s >= 0) runs.push([s, codes.length - 1, cur]);
  return runs;
}

/** 回看窗口选择器 + 当前状态卡（挂在拟合曲线面板上）。 */
function renderTrendPanel() {
  const m = S.result && S.result.models[S.sel];
  if (!m || !m.curve) return;

  // ---- 选择器
  const seg = $('trendSeg');
  if (seg) {
    seg.innerHTML = TREND_LEVELS.map(n =>
      `<button type="button" data-n="${n}" class="${n === S.lookback ? 'on' : ''}" aria-pressed="${n === S.lookback}">${n}</button>`
    ).join('');
    [...seg.children].forEach(b => {
      b.onclick = () => {
        const v = Number(b.dataset.n);
        if (v === S.lookback) return;
        S.lookback = v;
        renderTrendPanel();
        drawCurve(S.result.models[S.sel]);   // 色带要跟着重画
      };
    });
  }

  // ---- 状态（数据来自后端 src/trend_state.py，在日频序列上算好）
  const d = m.curve;
  const N = S.lookback;
  const tr = d.trend || {};
  const at = (tr.last || {})[String(N)];
  const hist = (tr.stats || {})[String(N)];
  const card = $('trendCard');
  if (!card) return;
  if (!at || !hist) {
    card.innerHTML = `<div class="tc-empty">样本不足 ${2 * N} 个交易日，无法判定。</div>`;
    return;
  }
  const st = TREND[at.state] || TREND.R;
  const posTxt = `${Math.round(at.pos * 100)}%`;
  const thin = N <= 2;
  card.innerHTML = `
    <div class="tc-head">
      <span class="tc-state" style="color:${st.color}">
        <i style="background:${st.color}"></i>${st.label}</span>
      <span class="tc-sub">合成基准 · 回看 ${N} 个交易日 ·
        本组 ${escapeHtml(at.win_start)} ~ ${escapeHtml(at.win_end)}，前一组 ${escapeHtml(at.prior_start)} ~ ${escapeHtml(at.prior_end)}</span>
    </div>
    <div class="tc-grid">
      <div><i>本组高点</i><b>${at.hr.toFixed(4)}</b>
        <em>出现在第 ${at.arg_h}/${N} 日</em></div>
      <div><i>本组低点</i><b>${at.lr.toFixed(4)}</b>
        <em>出现在第 ${at.arg_l}/${N} 日</em></div>
      <div><i>前一组高点</i><b>${at.hp.toFixed(4)}</b></div>
      <div><i>前一组低点</i><b>${at.lp.toFixed(4)}</b></div>
      <div><i>当前在区间位置</i><b>${posTxt}</b><em>0% = 区间最低</em></div>
    </div>
    <div class="tc-hist">
      <b>该回看窗口的历史可靠性（按日频全样本统计）：</b>
      体制态 ${hist.regime_runs} 段（中位 ${hist.regime_median} 天 /
      均值 ${hist.regime_mean} 天 / p90 ${hist.regime_p90} 天）
      · 拐头 ${hist.turn_runs} 次
      ${hist.turn_every ? `（平均每 ${hist.turn_every} 个交易日一次）` : ''}
      ${hist.regime_mean < 3 ? '　⚠ 段长过短：这个窗口下状态接近每天翻转，读不出趋势'
        : ''}
    </div>
    <div class="tc-legend">
      ${['U', 'D', 'R'].map(k =>
        `<span><i class="bar" style="background:${TREND[k].color}"></i>${TREND[k].label}</span>`
      ).join('')}
      ${TURN_CODES.map(k =>
        `<span><i class="dot" style="background:${TREND[k].color}"></i>${TREND[k].label}</span>`
      ).join('')}
      <span class="tc-lb">色带 = 状态区间　圆点 = 拐头（瞬时标记，仅 1 天）　
        拖动图表下方滑块放大后色带才可读（全区间看是一片细条纹）</span>
    </div>
    ${thin ? `<div class="tc-warn">回看窗口 ${N} 日只能比较单日/两日的涨跌：
      出不了「震荡」，也出不了「拐头」。要读形态请选 5 日以上。</div>` : ''}`;
}

function drawCurve(m) {
  const d = m.curve;
  const codes = ((d.trend || {}).codes || {})[String(S.lookback)] || '';
  // 体制态（上升/下降/震荡）→ 竖向色带；拐头是 1 天的瞬时标记，
  // 画成色带宽度不足 1 像素、根本看不见，所以改为在曲线上打点。
  const runs = trendRuns(d.dates, codes)
    .filter(([, , c]) => TURN_CODES.indexOf(c) < 0)
    .map(([a, b, c]) => ([
      { xAxis: d.dates[a], itemStyle: { color: TREND[c].color } },
      { xAxis: d.dates[b] },
    ]));
  const turns = [];
  for (let i = 0; i < codes.length; i++) {
    const c = codes[i];
    if (TURN_CODES.indexOf(c) >= 0) {
      turns.push({
        name: TREND[c].label,
        coord: [d.dates[i], d.synth[i]],
        value: TREND[c].label,
        itemStyle: { color: TREND[c].color },
      });
    }
  }
  // ★ 累计 alpha（log 尺度，起点 0）画在右轴：它回答"两条线为什么越走越远"。
  //   没有它，用户会把 alpha 积累误读成拟合失败。
  const hasAlpha = Array.isArray(d.alpha) && d.alpha.some(v => v !== null && !isNaN(v));
  const legendData = hasAlpha ? ['基金净值', '合成基准', '累计alpha(右轴)']
                              : ['基金净值', '合成基准'];
  chart('chartCurve', {
    grid: { left: 52, right: hasAlpha ? 58 : 18, top: 18, bottom: 34 },
    tooltip: { trigger: 'axis', backgroundColor: TIP_BG, borderColor: TIP_BORDER,
      textStyle: { color: TIP_FG, fontSize: 12 } },
    legend: { data: legendData, textStyle: { color: '#a9b6c8', fontSize: 11 },
      top: 0, itemWidth: 16, itemHeight: 8 },
    xAxis: { type: 'category', data: d.dates, ...AX, axisLabel: { ...AX.axisLabel, hideOverlap: true } },
    yAxis: [
      { type: 'value', scale: true, ...AX, axisLabel: { ...AX.axisLabel, formatter: v => v.toFixed(2) } },
      ...(hasAlpha ? [{
        type: 'value', scale: true, ...AX, position: 'right',
        splitLine: { show: false },
        axisLabel: { ...AX.axisLabel, formatter: v => (v >= 0 ? '+' : '') + v.toFixed(2) },
      }] : []),
    ],
    dataZoom: [{ type: 'inside' }, { type: 'slider', height: 15, bottom: 4,
      borderColor: TIP_BORDER, fillerColor: 'rgba(74,158,255,.12)',
      handleStyle: { color: '#4a9eff' }, textStyle: { color: '#6f7f96', fontSize: 9 } }],
    series: [
      { name: '基金净值', type: 'line', data: d.fund, showSymbol: false,
        lineStyle: { width: 1.9, color: PAL[0] } },
      { name: '合成基准', type: 'line', data: d.synth, showSymbol: false,
        lineStyle: { width: 1.4, color: PAL[1], type: 'dashed' },
        markArea: {
          silent: true, z: 0,
          // 色带密度很高（状态平均每 5 天切换一次，而绘图只有约 474 个点），
          // 全区间看就是一片细条纹，所以压到 0.13 —— 让价格曲线保持主体，
          // 放大到一两年区间后色带才真正可读。
          itemStyle: { opacity: 0.13, borderWidth: 0 },
          data: runs,
        },
        markPoint: {
          symbol: 'circle', symbolSize: 6,
          data: turns,
          label: { show: false },
          tooltip: { formatter: (p) => p.data.value },
        } },
      ...(hasAlpha ? [{
        name: '累计alpha(右轴)', type: 'line', data: d.alpha,
        yAxisIndex: 1, showSymbol: false,
        lineStyle: { width: 1.2, color: '#f0a020', type: 'dotted' },
        areaStyle: { opacity: 0.06, color: '#f0a020' },
      }] : []),
    ]
  });
}

function drawResid(m) {
  const d = m.residual;
  chart('chartResid', {
    grid: { left: 52, right: 18, top: 18, bottom: 34 },
    tooltip: { trigger: 'axis', backgroundColor: TIP_BG, borderColor: TIP_BORDER,
      textStyle: { color: TIP_FG, fontSize: 12 },
      valueFormatter: v => (v === null ? '—' : Number(v).toFixed(4)) },
    xAxis: { type: 'category', data: d.dates, ...AX, axisLabel: { ...AX.axisLabel, hideOverlap: true } },
    yAxis: { type: 'value', ...AX, axisLabel: { ...AX.axisLabel, formatter: v => v.toFixed(2) } },
    dataZoom: [{ type: 'inside' }, { type: 'slider', height: 15, bottom: 4,
      borderColor: TIP_BORDER, fillerColor: 'rgba(124,92,255,.12)',
      handleStyle: { color: '#7c5cff' }, textStyle: { color: '#6f7f96', fontSize: 9 } }],
    series: [{
      type: 'bar', data: (d.value || []).map(v =>
        v === null ? null : { value: v, itemStyle: { color: colOf(v) } }),
      barMaxWidth: 2.2,
      markLine: { silent: true, symbol: 'none',
        lineStyle: { color: '#64748b', type: 'dashed', width: 1 },
        label: { show: false }, data: [{ yAxis: 0 }] },
    }]
  });
}

function drawWHist(m) {
  const h = m.weights_hist;
  if (!h || !h.assets || !h.assets.length) {
    chart('chartWHist', { title: { text: '无权重历史', left: 'center',
      textStyle: { color: '#6f7f96', fontSize: 12, fontWeight: 'normal' } } });
    return;
  }
  chart('chartWHist', {
    grid: { left: 52, right: 18, top: 34, bottom: 34 },
    tooltip: { trigger: 'axis', backgroundColor: TIP_BG, borderColor: TIP_BORDER,
      textStyle: { color: TIP_FG, fontSize: 12 },
      valueFormatter: v => (v === null ? '—' : (v * 100).toFixed(1) + '%') },
    legend: { data: h.assets, textStyle: { color: '#a9b6c8', fontSize: 10.5 },
      top: 0, itemWidth: 13, itemHeight: 7, type: 'scroll' },
    xAxis: { type: 'category', data: h.dates, ...AX, axisLabel: { ...AX.axisLabel, hideOverlap: true } },
    yAxis: { type: 'value', ...AX, axisLabel: { ...AX.axisLabel, formatter: v => (v * 100).toFixed(0) + '%' } },
    dataZoom: [{ type: 'inside' }, { type: 'slider', height: 15, bottom: 4,
      borderColor: TIP_BORDER, fillerColor: 'rgba(74,158,255,.12)',
      handleStyle: { color: '#4a9eff' }, textStyle: { color: '#6f7f96', fontSize: 9 } }],
    series: h.assets.map((a, i) => ({
      name: a, type: 'line', stack: 'w', areaStyle: { opacity: 0.68 },
      showSymbol: false, lineStyle: { width: 0.6 },
      itemStyle: { color: PAL[i % PAL.length] },
      data: h.series[i]
    }))
  });
}

function drawWeights(m) {
  const items = (m.latest_weights && m.latest_weights.items) || [];
  const arr = items.slice().reverse();
  if (!arr.length) {
    chart('chartWeights', { title: { text: '无权重数据', left: 'center',
      textStyle: { color: '#6f7f96', fontSize: 12, fontWeight: 'normal' } } });
    return;
  }
  chart('chartWeights', {
    grid: { left: 92, right: 62, top: 10, bottom: 24 },
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' },
      backgroundColor: TIP_BG, borderColor: TIP_BORDER, textStyle: { color: TIP_FG, fontSize: 12 },
      valueFormatter: v => (v === null ? '—' : (v * 100).toFixed(2) + '%') },
    xAxis: { type: 'value', ...AX, axisLabel: { ...AX.axisLabel, formatter: v => (v * 100).toFixed(0) + '%' } },
    yAxis: { type: 'category', data: arr.map(x => x.name), ...AX,
      axisLabel: { ...AX.axisLabel, fontSize: 11 } },
    series: [{
      type: 'bar', barMaxWidth: 15,
      data: arr.map((x, i) => ({ value: x.weight,
        itemStyle: { color: PAL[(arr.length - 1 - i) % PAL.length] } })),
      label: { show: true, position: 'right', color: '#a9b6c8', fontSize: 10.5,
        formatter: p => (p.value * 100).toFixed(1) + '%' }
    }]
  });
}

// ==================================================================== 超参表单
function renderTuner() {
  const k = S.sel; if (!k) return;
  const spec = S.cat.models.find(m => m.key === k);
  if (!spec) return;
  const cur = Object.assign({}, spec.params, S.params[k] || {});
  const HINTS = {
    alpha_scale: '正则强度缩放，越大越稀疏',
    l1_ratio: 'L1 占比，越大越稀疏',
    max_assets: '最多保留几个指数',
    min_weight: '低于此权重视为噪声',
    top_k: '按相关性取前 K 个',
    n_components: '主成分个数',
    learning_rate: ' boosting 学习率',
    max_iter: '提升轮数 / 迭代次数',
    max_depth: '树最大深度',
    n_estimators: '树棵数',
    hidden: '隐藏层，如 32,16',
  };
  $('tunerBody').innerHTML = Object.entries(spec.params).map(([pk, dflt]) => {
    const v = cur[pk];
    const key = escapeHtml(pk);
    let inp;
    if (pk === 'hidden') {
      inp = `<input type="text" data-pk="${key}" value="${escapeHtml((v || []).join(','))}">`;
    } else if (typeof dflt === 'boolean') {
      inp = `<input type="checkbox" data-pk="${key}" ${v ? 'checked' : ''}>`;
    } else if (typeof dflt === 'number') {
      const step = dflt < 0.01 ? 0.01 : dflt < 1 ? 0.01 : 1;
      inp = `<input type="number" data-pk="${key}" value="${escapeHtml(v)}" step="${step}">`;
    } else {
      inp = `<input type="text" data-pk="${key}" value="${escapeHtml(v)}">`;
    }
    return `<div class="pfield"><label>${key}</label>${inp}
      <span class="hint">默认 ${escapeHtml(JSON.stringify(dflt))} · ${escapeHtml(HINTS[pk] || '')}</span></div>`;
  }).join('');
}

async function applyParams() {
  const k = S.sel; if (!k) return;
  const spec = S.cat.models.find(m => m.key === k);
  const o = {};
  const fields = [...$('tunerBody').querySelectorAll('[data-pk]')];
  for (const el of fields) {
    const pk = el.dataset.pk;
    if (el.type === 'checkbox') { o[pk] = el.checked; continue; }
    const dflt = spec.params[pk];
    let v = el.value;
    if (pk === 'hidden') {
      v = v.split(/[,，]/).map(x => Number(x.trim()));
      if (!v.length || v.some(n => !Number.isInteger(n) || n <= 0)) { showAlert('隐藏层需填写正整数，例如 32,16'); return; }
    } else if (typeof dflt === 'number') {
      if (!v.trim() || !Number.isFinite(Number(v))) { showAlert(`${pk} 需填写有效数值`); return; }
      v = Number(v);
    }
    o[pk] = v;
  }
  const token = ++fundGeneration;
  correlationGeneration++;
  setFundBusy(true);
  $('progressWrap').hidden = false;
  setProgress('重新学习 ' + spec.name, 0.02, '');
  try {
    const m = S.result.meta;
    const r = await api(API + '/analyze', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: S.result.code, models: m.models,
        params: Object.assign({}, m.params, { [k]: o }),
        max_rebal: m.max_rebal, auto_equity: m.auto_equity,
        start: m.window_requested || m.start,
        end: ('window_requested_end' in m) ? m.window_requested_end : m.end })
    });
    if (token !== fundGeneration) return;
    if (r.cached) applyResult(r.result);
    else await poll(r.job_id, token);
  } catch (e) {
    if (token === fundGeneration) showAlert('重新学习失败：' + e.message);
  } finally {
    if (token === fundGeneration) { $('progressWrap').hidden = true; setFundBusy(false); }
  }
}

// ==================================================================== 净值
function renderNav() {
  const n = S.result.nav;
  chart('chartNav', {
    grid: { left: 56, right: 18, top: 14, bottom: 34 },
    tooltip: { trigger: 'axis', backgroundColor: TIP_BG, borderColor: TIP_BORDER,
      textStyle: { color: TIP_FG, fontSize: 12 },
      valueFormatter: v => (v === null ? '—' : Number(v).toFixed(4)) },
    xAxis: { type: 'category', data: n.dates, ...AX, axisLabel: { ...AX.axisLabel, hideOverlap: true } },
    yAxis: { type: 'value', scale: true, ...AX, axisLabel: { ...AX.axisLabel, formatter: v => v.toFixed(2) } },
    dataZoom: [{ type: 'inside' }, { type: 'slider', height: 15, bottom: 4,
      borderColor: TIP_BORDER, fillerColor: 'rgba(74,158,255,.12)',
      handleStyle: { color: '#4a9eff' }, textStyle: { color: '#6f7f96', fontSize: 9 } }],
    series: [{
      type: 'line', data: n.nav, showSymbol: false,
      lineStyle: { width: 1.9, color: PAL[0] },
      areaStyle: { color: { type: 'linear', x: 0, y: 0, x2: 0, y2: 1,
        colorStops: [{ offset: 0, color: 'rgba(74,158,255,.28)' },
                     { offset: 1, color: 'rgba(74,158,255,0)' }] } },
      markLine: { silent: true, symbol: 'none',
        lineStyle: { color: '#6f7f96', type: 'dashed', width: 1 },
        data: [{ yAxis: n.nav[0] }] }
    }]
  });

  chart('chartDD', {
    grid: { left: 56, right: 18, top: 14, bottom: 30 },
    tooltip: { trigger: 'axis', backgroundColor: TIP_BG, borderColor: TIP_BORDER,
      textStyle: { color: TIP_FG, fontSize: 12 }, valueFormatter: v => v == null ? '—' : (v * 100).toFixed(2) + '%' },
    xAxis: { type: 'category', data: n.dates, ...AX, axisLabel: { ...AX.axisLabel, hideOverlap: true } },
    yAxis: { type: 'value', ...AX, axisLabel: { ...AX.axisLabel, formatter: v => (v * 100).toFixed(0) + '%' } },
    series: [{ type: 'line', data: n.drawdown, showSymbol: false,
      lineStyle: { width: 1.2, color: DOWN },
      areaStyle: { color: 'rgba(18,184,134,.22)' } }]
  });

  chart('chartVol', {
    grid: { left: 56, right: 18, top: 14, bottom: 30 },
    tooltip: { trigger: 'axis', backgroundColor: TIP_BG, borderColor: TIP_BORDER,
      textStyle: { color: TIP_FG, fontSize: 12 }, valueFormatter: v => v == null ? '—' : (v * 100).toFixed(1) + '%' },
    xAxis: { type: 'category', data: n.dates, ...AX, axisLabel: { ...AX.axisLabel, hideOverlap: true } },
    yAxis: { type: 'value', ...AX, axisLabel: { ...AX.axisLabel, formatter: v => (v * 100).toFixed(0) + '%' } },
    series: [{ type: 'line', data: n.vol60, showSymbol: false,
      lineStyle: { width: 1.3, color: PAL[3] } }]
  });

  drawMonthly(n.monthly, n.years);
}

function renderFundForecast() {
  const f = S.result && S.result.forecast;
  const el = $('fundForecast'), note = $('fundForecastNote');
  if (!el) return;
  // C2 第4条：覆盖清单与分组必须始终可见，缺样本/停更/单类别/训练失败不许消失
  const cov = (f && f.coverage) || {};
  const okStates = ['none', 'known', 'present', 'sufficient', 'both'];
  const issues = (cov.items || []).filter(i => okStates.indexOf(i.status) < 0);
  const groups = (cov.groups || []).map(g => g.kind === 'fund_type'
    ? `类型 ${g.name}`
    : `环境 ${g.name} ${g.n} 笔${g.ok ? '' : '（样本不足）'}`).join(' · ');
  const covHtml =
    (cov.items ? `<br/>覆盖清单：<b>${issues.length
      ? issues.map(i => `${i.item}：${i.detail}`).join('；')
      : '无缺项'}</b>` : '') +
    (groups ? `<br/>分组：${escapeHtml(groups)}` : '');
  if (!f || !f.available) {
    const why = (f && f.reason) || '净值样本不足，方向概率不可用';
    el.innerHTML =
      `<div class="kpi bad"><div class="lb">方向概率</div>` +
      `<div class="vl">不可用</div><div class="sb">${escapeHtml(why)}</div></div>`;
    if (note) note.innerHTML =
      '方向模型未通过可用性检查，因此<b>不显示任何概率</b>，避免被误读成正常值。' + covHtml;
    return;
  }
  el.innerHTML = f.horizons.map(h => {
    const p = (h.ok && h.probability != null)
      ? (h.probability * 100).toFixed(1) + '%' : '不可用';
    const ev = h.evaluation || {};
    const clock = h.horizon_basis === 'calendar_sessions' ? '交易日历' : '有效净值日';
    const evTxt = (ev.ok && ev.n)
      ? `历史滚动验证准确率 ${((ev.accuracy ?? 0) * 100).toFixed(1)}% · 基准 ${((ev.baseline_accuracy ?? 0) * 100).toFixed(1)}% · n=${ev.n}`
      : '历史滚动验证样本不足';
    // C3：证据状态/样本/时钟/校准逐项展示；未校准就写未校准，不给"可靠性"数字
    const stateTxt = h.evidence_label
      ? `证据：${h.evidence_label}` : '证据：未知';
    const calTxt = (h.calibration && h.calibration.status === 'not_calibrated')
      ? '未校准' : '—';
    const cls = !h.ok ? 'bad' : (h.advantage ? 'good' : 'warn');
    return `<div class="kpi ${cls}">
      <div class="lb">未来 ${h.horizon} 日上涨概率</div>
      <div class="vl">${p}</div>
      <div class="sb">${escapeHtml(stateTxt)} · 周期时钟 ${clock} · 校准 ${calTxt}<br>` +
      `历史上涨基准 ${h.baseline != null ? (h.baseline * 100).toFixed(1) + '%' : '—'}<br>${escapeHtml(evTxt)}</div>
    </div>`;
  }).join('');
  if (note) note.innerHTML =
    `${escapeHtml(f.disclaimer || '')} 上方趋势色带只描述<b>已经发生</b>的形态；本区块才是方向概率，` +
    `截止 ${escapeHtml(f.as_of || '—')}，周期按${f.horizons && f.horizons[0] && f.horizons[0].horizon_basis === 'calendar_sessions' ? '交易日历' : '有效净值日'}计数；` +
    '概率未做校准，证据状态只说明样本是否足够，不等于已验证；两者都不构成买卖建议。' + covHtml;
}

function drawMonthly(monthly, years) {
  if (!monthly || !Object.keys(monthly).length) {
    chart('chartMonthly', { title: { text: '数据不足', left: 'center',
      textStyle: { color: '#6f7f96', fontSize: 12, fontWeight: 'normal' } } });
    return;
  }
  const yearsR = years.slice().reverse();
  const data = [];
  yearsR.forEach((y, yi) => {
    for (let mth = 1; mth <= 12; mth++) {
      const v = (monthly[y] || {})[String(mth)];
      data.push([mth - 1, yi,
        v === undefined || v === null ? '-' : +(v * 100).toFixed(2)]);
    }
  });
  chart('chartMonthly', {
    grid: { left: 52, right: 18, top: 12, bottom: 46 },
    tooltip: { position: 'top', backgroundColor: TIP_BG, borderColor: TIP_BORDER,
      textStyle: { color: TIP_FG, fontSize: 12 },
      formatter: p => {
        const m = String(p.value[0] + 1).padStart(2, '0');
        const head = `${escapeHtml(yearsR[p.value[1]])}-${m}`;
        return p.value[2] === '-' ? `${head}<br/><b>无数据</b>`
          : `${head}<br/><b style="color:${colOf(p.value[2])}">${p.value[2]}%</b>`;
      } },
    xAxis: { type: 'category', data: Array.from({ length: 12 }, (_, i) => i + 1 + '月'),
      ...AX, splitArea: { show: true, areaStyle: { color: ['rgba(255,255,255,.015)', 'transparent'] } } },
    yAxis: { type: 'category', data: yearsR, ...AX,
      axisLabel: { ...AX.axisLabel, fontSize: 10.5 } },
    visualMap: { min: -25, max: 25, calculable: false, orient: 'horizontal',
      left: 'center', bottom: 4, itemHeight: 90, itemWidth: 12,
      textStyle: { color: '#6f7f96', fontSize: 10 },
      inRange: { color: HEAT } },
    series: [{ type: 'heatmap', data,
      label: { show: true, fontSize: 9.5, color: '#dbe4f0',
        formatter: p => p.value[2] === '-' ? '' : p.value[2].toFixed(1) },
      itemStyle: { borderColor: HEAT_BG, borderWidth: 1.5 } }]
  });
}

// ==================================================================== 相关性
function renderCorr() {
  const c = S.result.correlation;

  const top = c.top.slice().reverse();
  chart('chartCorrBar', {
    grid: { left: 96, right: 58, top: 10, bottom: 24 },
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' },
      backgroundColor: TIP_BG, borderColor: TIP_BORDER, textStyle: { color: TIP_FG, fontSize: 12 },
      formatter: p => {
        const r = top[p[0].dataIndex];
        return `<b>${escapeHtml(r.name)}</b><br/>${escapeHtml(r.layer)}<br/>相关系数 ${fmtSign(r.corr, 4)}`;
      } },
    xAxis: { type: 'value', min: -1, max: 1, ...AX },
    yAxis: { type: 'category', data: top.map(x => x.name), ...AX,
      axisLabel: { ...AX.axisLabel, fontSize: 10.5 } },
    series: [{
      type: 'bar', barMaxWidth: 14,
      data: top.map(x => ({ value: x.corr, itemStyle: { color: colOf(x.corr) } })),
      label: { show: true, position: 'right', fontSize: 10.5, color: '#a9b6c8',
        formatter: p => fmtSign(p.value, 2) }
    }]
  });

  const L = c.layers.slice();
  chart('chartLayer', {
    grid: { left: 96, right: 58, top: 10, bottom: 24 },
    tooltip: { trigger: 'axis', backgroundColor: TIP_BG, borderColor: TIP_BORDER,
      textStyle: { color: TIP_FG, fontSize: 12 },
      formatter: p => { const r = L[p[0].dataIndex];
        return `<b>${escapeHtml(r.layer)}</b><br/>包含 ${r.n} 个指数<br/>平均相关 ${fmtSign(r.avg_corr, 3)}`; } },
    xAxis: { type: 'value', min: -1, max: 1, ...AX },
    yAxis: { type: 'category', data: L.map(x => x.layer), ...AX,
      axisLabel: { ...AX.axisLabel, fontSize: 10.5 } },
    series: [{
      type: 'bar', barMaxWidth: 20,
      data: L.map(x => ({ value: x.avg_corr, itemStyle: { color: colOf(x.avg_corr) } })),
      label: { show: true, position: 'right', fontSize: 11, color: '#a9b6c8',
        formatter: p => `${fmtSign(p.value, 3)} (${L[p.dataIndex].n})` }
    }]
  });

  drawMatrix(c.matrix);
  drawRollCorr(c.rolling);

  $('driftNote').innerHTML = (c.drift || []).map(d => {
    const big = Math.abs(d.delta || 0) > 0.10;
    return `<div class="card ${big ? 'warn' : 'info'}" style="margin-bottom:10px">
      <div class="hd">${escapeHtml(d.name)} · 相关性 ${fmtSign(d.delta, 3)}</div>
      <div class="bd">前段 ${fmtSign(d.early, 3)} → 后段 ${fmtSign(d.late, 3)}。
      ${big ? '<b>变化超过 0.10，风格发生实质漂移。</b>' : '变化在 0.10 以内，暴露相对稳定。'}
      </div></div>`;
  }).join('');
}

function drawMatrix(mx) {
  const data = [];
  mx.rows.forEach((r, i) => mx.cols.forEach((c, j) => {
    const v = mx.values[i][j];
    if (v !== null) data.push([j, i, v]);
  }));
  chart('chartMatrix', {
    grid: { left: 118, right: 18, top: 8, bottom: 92 },
    tooltip: { position: 'top', backgroundColor: TIP_BG, borderColor: TIP_BORDER,
      textStyle: { color: TIP_FG, fontSize: 12 },
      formatter: p => `${escapeHtml(mx.rows[p.value[1]])} × ${escapeHtml(mx.cols[p.value[0]])}<br/><b>${fmtSign(p.value[2], 3)}</b>` },
    xAxis: { type: 'category', data: mx.cols, ...AX,
      axisLabel: { ...AX.axisLabel, rotate: 52, fontSize: 9.5, interval: 0 } },
    yAxis: { type: 'category', data: mx.rows, ...AX,
      axisLabel: { ...AX.axisLabel, fontSize: 9.5, interval: 0 } },
    visualMap: { min: -1, max: 1, calculable: true, orient: 'horizontal',
      left: 'center', bottom: 4, itemWidth: 11, itemHeight: 110,
      textStyle: { color: '#6f7f96', fontSize: 10 },
      inRange: { color: HEAT2 } },
    series: [{ type: 'heatmap', data,
      label: { show: true, fontSize: 8.5, color: '#c8d3e2',
        formatter: p => p.value[2].toFixed(2) },
      itemStyle: { borderColor: HEAT_BG, borderWidth: 1 },
      emphasis: { itemStyle: { borderColor: HEAT_EMP, borderWidth: 1.5 } } }]
  });
}

function drawRollCorr(roll) {
  const keys = Object.keys(roll || {});
  if (!keys.length) {
    chart('chartRollCorr', { title: { text: '数据不足', left: 'center',
      textStyle: { color: '#6f7f96', fontSize: 12, fontWeight: 'normal' } } });
    return;
  }
  chart('chartRollCorr', {
    grid: { left: 56, right: 18, top: 34, bottom: 34 },
    tooltip: { trigger: 'axis', backgroundColor: TIP_BG, borderColor: TIP_BORDER,
      textStyle: { color: TIP_FG, fontSize: 12 } },
    legend: { data: keys, textStyle: { color: '#a9b6c8', fontSize: 10.5 },
      top: 0, itemWidth: 14, itemHeight: 7, type: 'scroll' },
    xAxis: { type: 'category', data: roll[keys[0]].dates, ...AX,
      axisLabel: { ...AX.axisLabel, hideOverlap: true } },
    yAxis: { type: 'value', min: -1, max: 1, ...AX },
    dataZoom: [{ type: 'inside' }, { type: 'slider', height: 14, bottom: 4,
      borderColor: TIP_BORDER, fillerColor: 'rgba(74,158,255,.12)',
      handleStyle: { color: '#4a9eff' }, textStyle: { color: '#6f7f96', fontSize: 9 } }],
    series: keys.map((k, i) => ({
      name: k, type: 'line', showSymbol: false,
      lineStyle: { width: 1.4 },
      itemStyle: { color: PAL[i % PAL.length] },
      data: roll[k].values
    }))
  });
}

// ==================================================================== 买卖决策回测
function initBacktestPicker() {
  S.cat.models.forEach(m => {
    const o = document.createElement('option');
    o.value = m.key; o.textContent = m.name;
    $('btModel').appendChild(o);
  });
}

function syncBacktestDefaults() {
  const st = S.result.nav.stats;
  // ★ 用户手动改过就尊重用户；否则每次都跟随当前分析窗口。
  //   旧实现只在为空时预填：从 5 年切到 2 年重跑后，回测起点仍停在 5 年前，
  //   与页面显示的窗口不一致（回测静默跑在别的区间上）。
  $('btStart').onchange = $('btEnd').onchange = () => { S.btManual = true; };
  if (!S.btManual) {
    if (st.start) $('btStart').value = st.start;
    if (st.end) $('btEnd').value = st.end;
  }
  if (S.sel && S.cat.models.some(m => m.key === S.sel)) $('btModel').value = S.sel;
  $('btAuto').checked = S.result.meta.auto_equity;
  for (const id of ['btStart', 'btEnd']) { $(id).min = st.start; $(id).max = st.end; }
}

async function runBacktest() {
  if (!S.result) { showAlert('请先分析一只基金'); return; }
  const start = $('btStart').value, end = $('btEnd').value;
  const st = S.result.nav.stats;
  const inputs = $('backtestSection').querySelectorAll('input');
  for (const input of inputs) if (!input.reportValidity()) return;
  if (start && end && start >= end) { showAlert('起始日需早于结束日'); return; }
  if ((start && start < st.start) || (end && end > st.end)) { showAlert('回测日期需在当前基金分析区间内'); return; }
  // 拟合需要至少 60 个交易日预热；起点之前样本不足时后端必然拒绝，
  // 先在这里给出可读提示，别白占一次任务队列名额。结果不带日期轴时不拦截。
  const navDates = S.result.nav?.dates || [];
  if (start && navDates.length) {
    const warmup = navDates.filter(d => d < start).length;
    if (warmup < 60) {
      showAlert(`回测起点前只有 ${warmup} 个交易日，预热不足 60 个交易日；请把回测起点后移。`);
      return;
    }
  }

  const token = ++fundGeneration;
  correlationGeneration++;
  setFundBusy(true);
  showAlert(null);
  $('progressWrap').hidden = false;
  setProgress('提交回测任务…', 0.02, '');
  try {
    const r = await api(API + '/backtest', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: S.result.code,
        model: $('btModel').value,
        auto_equity: $('btAuto').checked,
        start: start || null,
        end: end || null,
        window_start: S.result.meta.window_requested || S.result.meta.start,
        window_end: S.result.meta.window_requested_end || S.result.meta.end,
        params: S.result.meta.params?.[$('btModel').value] || {},
        max_rebal: S.result.meta.max_rebal,
      })
    });
    if (token !== fundGeneration) return;
    activeJob = r.job_id;
    await pollBacktest(r.job_id, token);
  } catch (e) {
    if (token !== fundGeneration) return;
    $('progressWrap').hidden = true;
    showAlert('回测失败：' + e.message);
  } finally {
    if (token === fundGeneration) {
      activeJob = null;
      setFundBusy(false);
    }
  }
}

async function pollBacktest(jid, token = fundGeneration) {
  const MAX_POLLS = 1500;   // 800ms × 200 + 2s × 1300 ≈ 35 分钟
  activeJob = jid;
  let attempts = 0;
  while (token === fundGeneration) {
    await new Promise(r => setTimeout(r, attempts > 200 ? 2000 : 800));
    while (typeof pagePaused !== 'undefined' && pagePaused) {
      await new Promise(r => setTimeout(r, 1000));
      if (token !== fundGeneration) return;
    }
    if (token !== fundGeneration) return;
    if (++attempts > MAX_POLLS) {
      $('progressWrap').hidden = true;
      showAlert('回测等待超时（约 35 分钟）。任务可能仍在后台运行，可稍后重试。');
      return;
    }
    let j;
    try { j = await api(API + '/job/' + jid); }
    catch (e) { if (token !== fundGeneration) return; showAlert('回测查询失败：' + e.message); $('progressWrap').hidden = true; return; }
    if (token !== fundGeneration) return;
    setProgress(j.stage, j.progress, j.detail);
    if (j.status === 'done') {
      const r = await api(API + '/result/' + jid);
      if (token !== fundGeneration) return;
      $('progressWrap').hidden = true;
      renderBacktest(r.result);
      return;
    }
    if (j.status === 'error') {
      $('progressWrap').hidden = true;
      showAlert('回测失败：' + j.error);
      return;
    }
  }
}

async function runHoldings() {
  if (!S.result) { showAlert('请先分析一只基金'); return; }
  if (activeJob || $('holdRun').disabled) { showAlert('已有基金任务正在运行，请完成或取消后再试'); return; }
  const token = ++fundGeneration;
  const holdingsToken = holdingsGeneration;
  const result = S.result;
  S.holdings = null;
  updateFundStatus();
  correlationGeneration++;
  setFundBusy(true);
  showAlert(null);
  $('holdMsg').textContent = '';
  $('holdOut').hidden = true;
  $('progressWrap').hidden = false;
  setProgress('提交持仓拟合任务…', 0.02, '');
  try {
    const m = result.meta;
    const r = await api(API + '/holdings', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: result.code, refresh: false, auto_equity: m.auto_equity,
        start: ('window_requested' in m) ? m.window_requested : m.start,
        end: ('window_requested_end' in m) ? m.window_requested_end : m.end })
    });
    if (token !== fundGeneration || holdingsToken !== holdingsGeneration) return;
    await pollHoldings(r.job_id, token, holdingsToken);
  } catch (e) {
    if (token !== fundGeneration || holdingsToken !== holdingsGeneration) return;
    $('progressWrap').hidden = true;
    showAlert('持仓拟合失败：' + e.message);
  } finally {
    if (token === fundGeneration) {
      activeJob = null;
      setFundBusy(false);
    }
  }
}

async function pollHoldings(jid, token, holdingsToken) {
  const MAX_POLLS = 1500;
  const current = () => token === fundGeneration && holdingsToken === holdingsGeneration;
  activeJob = jid;
  let attempts = 0;
  while (current()) {
    await new Promise(r => setTimeout(r, attempts > 200 ? 2000 : 800));
    while (typeof pagePaused !== 'undefined' && pagePaused) {
      await new Promise(r => setTimeout(r, 1000));
      if (!current()) return;
    }
    if (!current()) return;
    if (++attempts > MAX_POLLS) {
      $('progressWrap').hidden = true;
      showAlert('持仓拟合等待超时。任务可能仍在后台运行。');
      return;
    }
    let j;
    try { j = await api(API + '/job/' + jid); }
    catch (e) {
      if (!current()) return;
      $('progressWrap').hidden = true;
      showAlert('持仓拟合查询失败：' + e.message);
      return;
    }
    if (!current()) return;
    setProgress(j.stage, j.progress, j.detail);
    if (j.status === 'done') {
      const r = await api(API + '/result/' + jid);
      if (!current()) return;
      $('progressWrap').hidden = true;
      renderHoldings(r.result);
      return;
    }
    if (j.status === 'error') {
      $('progressWrap').hidden = true;
      showAlert('持仓拟合失败：' + j.error);
      return;
    }
  }
}

function _cell(v, pct, dec) {
  if (v === null || v === undefined || Number.isNaN(v)) return '—';
  if (pct) return (Number(v) * 100).toFixed(dec ?? 1) + '%';
  if (Number.isFinite(Number(v)) && typeof v !== 'string') return Number(v).toFixed(dec ?? 2);
  return String(v);
}

function fillHoldTable(el, rows, cols, pctCols = [], decCols = {}) {
  if (!el) return;
  const head = `<tr>${cols.map(c => `<th>${escapeHtml(c)}</th>`).join('')}</tr>`;
  const body = rows.map(r => `<tr>${cols.map(c => {
    const pct = pctCols.includes(c);
    return `<td>${escapeHtml(_cell(r[c], pct, decCols[c]))}</td>`;
  }).join('')}</tr>`).join('');
  el.innerHTML = head + body;
}

function renderHoldings(h) {
  const out = $('holdOut'), msg = $('holdMsg');
  S.holdings = h;
  updateFundStatus();
  if (!h || !h.ok) {
    out.hidden = true;
    msg.textContent = '未生成：' + ((h && h.reason) || '持仓数据不可用');
    return;
  }
  out.hidden = false;
  const missing = h.completeness?.missing || [];
  msg.textContent = h.status === 'partial'
    ? '部分可用 · ' + missing.map(x => x.item + '：' + x.reason).join('；') : '';
  const s = h.summary || {};
  const cell = (...args) => escapeHtml(_cell(...args));
  $('holdSummary').innerHTML =
    `<div class="kpi"><div class="lb">可用期数</div><div class="vl">${escapeHtml(s.n_periods ?? 0)}</div>` +
    `<div class="sb">半年报/年报</div></div>` +
    `<div class="kpi"><div class="lb">平均绝对偏差</div><div class="vl">${cell(s.mad_mean, true, 1)}</div>` +
    `<div class="sb">RBSA − 真实行业权重</div></div>` +
    `<div class="kpi"><div class="lb">权重相关</div><div class="vl">${cell(s.corr_mean, false, 2)}</div>` +
    `<div class="sb">${cell(s.corr_first, false, 2)} → ${cell(s.corr_last, false, 2)}</div></div>` +
    `<div class="kpi"><div class="lb">行业覆盖率</div><div class="vl">${cell(s.coverage_mean, true, 0)}</div>` +
    `<div class="sb">未映射 ${cell(s.unmapped_mean, true, 0)}（不是现金）</div></div>`;
  const n = h.notes || {};
  const b = h.benchmark || {};
  const m = h.meta || {};
  const fitNote = m.start && m.end ? `拟合区间 ${m.start} 至 ${m.end} · ${m.model} · ` +
    `${m.auto_equity ? '逐窗估计仓位' : '固定仓位 ' + _cell(m.equity_ratio, true, 0)} · ` +
    `${m.window} 日训练窗口，每 ${m.refit} 个有效交易日重估 · ` +
    `${m.nav_basis === 'cum' ? '累计净值' : '总回报净值'}` : '';
  const miss = b.missing_industries || [];
  const benchNote = ['[警示] 行业面板缺失 ' + miss.length + ' 个持仓行业' +
    (miss.length ? '（' + miss.join('、') + '）' : '') +
    '，其权重按 0 收益处理，不按现金计息。', b.residual_treatment]
    .filter(Boolean).join(' ');
  $('holdNotes').textContent = [fitNote, n.broad, n.coverage, n.unmapped_not_cash, b.note,
    n.benchmark_compare, n.benchmark_residual, miss.length ? benchNote : b.residual_treatment]
    .filter(Boolean).join(' ');
  fillHoldTable($('holdPeriods'), (h.periods || []).slice(-8),
    ['季末', '披露约', '共同行业数', '平均绝对偏差', '权重相关', '未映射权重', '持仓合计'],
    ['平均绝对偏差', '未映射权重', '持仓合计'], { '权重相关': 2 });
  $('holdComparePanel').hidden = !h.compare?.ok;
  fillHoldTable($('holdCompare'), h.compare?.ok ? h.compare.stats || [] : [],
    ['基准', '区间收益', '年化收益', '年化波动', '与基金相关', '信息比率IR'],
    ['区间收益', '年化收益', '年化波动', '与基金相关'], { '信息比率IR': 2 });
}

function renderBacktest(p) {
  $('btOut').hidden = false;
  try {
    renderBtCurrent(p);
    drawBtEquity(p);
    renderBtVariantNotes(p);
    renderBtQuality(p);
    drawBtHealth(p);
    renderBtKpis(p);
    renderBtMetrics(p);
    renderBtTrades(p);
  } catch (error) {
    // 同上：宁可整块隐藏并说明原因，也不留"新指标 + 旧曲线"的混合页。
    $('btOut').hidden = true;
    showAlert('回测结果不完整，已隐藏不完整的页面：' + error.message + '。请重新运行回测。');
    return;
  }
  $('btOut').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderBtQuality(p) {
  const el = $('btQuality');
  if (!el) return;
  const q = (p.meta || {}).data_quality || {};
  const parts = [];
  if (q.status && q.status !== 'ok') {
    parts.push(`数据质量 ${q.status}：${(q.reasons || []).join('；') || '原因未提供'}`);
  }
  if (p.meta && p.meta.nav_degraded) {
    parts.push(`净值口径已降级为累计净值（${p.meta.nav_degraded_reason || '总回报构造失败'}），回测结论不可按总回报解读`);
  }
  if (p.meta?.registration?.status) parts.push(registrationText(p.meta.registration));
  el.textContent = parts.join(' ');
  el.hidden = parts.length === 0;
}

function registrationText(registration) {
  const reasons = {
    cache_hit: '复用已计算结果', duplicate: '同日同来源同周期已有首条记录',
    historical_window: '历史窗口', stale_nav: '净值并非最新已核验会话',
    availability_unknown: '缺少可核验的净值或时点证据', matured: '评估窗口已结束',
    refresh_failed: '数据刷新失败', write_failed: '台账写入失败',
    no_eligible_rows: '无可入账的预测或触发事件', cancelled: '任务已取消或尝试已失效',
  };
  const reason = reasons[registration.reason] || registration.reason || registration.status;
  if (registration.status === 'recorded') return `本次入账 ${registration.recorded} 条`;
  if (registration.recorded) return `本次入账 ${registration.recorded} 条，其余跳过（${reason}）`;
  return `本次未入账（${reason}）`;
}

function renderBtVariantNotes(p) {
  const el = $('btVariantNotes');
  if (!el) return;
  const txt = valuationText(p.valuation);
  el.textContent = txt
    ? `「仅赛道估值通道」曲线说明：${txt}。该曲线不是买卖建议，仅用于对照。`
    : '';
}

function renderBtCurrent(p) {
  const c = p.current, el = $('btCurrent'), note = $('btCurrentNote');
  if (!el) return;
  if (!c) { el.innerHTML = ''; if (note) note.textContent = ''; return; }
  if (!c.available) {
    el.innerHTML = `<div class="kpi bad"><div class="lb">模型状态</div>` +
      `<div class="vl">不可用</div><div class="sb">健康分缺失，未给出门控仓位</div></div>`;
    if (note) note.textContent = (c.notes || []).join(' ') || '模型参考值，非投资建议。';
    return;
  }
  const cls = c.degraded ? 'warn' : (c.position === 1 ? 'good' : 'bad');
  const noteTxt = [c.disclaimer, p.meta && p.meta.cost_assumption,
    '健康分衡量的是拟合可信度（模型能否解释该基金），不是对市场涨跌的判断；此处仓位为二值门控状态，不是目标配置。']
    .concat(c.notes || []).filter(Boolean).join(' ');
  el.innerHTML =
    `<div class="kpi ${cls}"><div class="lb">模型状态</div>` +
    `<div class="vl">${escapeHtml(c.state)}</div>` +
    `<div class="sb">${c.degraded ? '降级/仅供参考' : '健康门控正常'}</div></div>` +
    `<div class="kpi"><div class="lb">门控仓位 · 0/100%</div>` +
    `<div class="vl">${c.position_pct == null ? '—' : (c.position_pct * 100).toFixed(0) + '%'}</div>` +
    `<div class="sb">${escapeHtml(c.date)} 收盘决策 · 非目标配置</div></div>` +
    `<div class="kpi ${c.degraded ? 'warn' : ''}"><div class="lb">健康分</div>` +
    `<div class="vl">${c.health == null ? '不可用' : Number(c.health).toFixed(2)}</div>` +
    `<div class="sb">离场线 ${Number(p.meta.thresholds.exit).toFixed(2)}` +
    (c.distance_to_exit == null ? '' : ` · 距线 ${Number(c.distance_to_exit).toFixed(2)}`) + `</div></div>`;
  if (note) note.textContent = noteTxt;
}

function btLineStyle(k) {
  if (k.includes('健康')) return { width: 2.2, color: PAL[0] };
  if (k.includes('趋势')) return { width: 1.4, color: PAL[3] };
  if (k.includes('恒定')) return { width: 1.2, color: FLAT, type: 'dashed' };
  return { width: 1.3, color: PAL[1], type: 'dashed' };   // 买入持有
}

function drawBtEquity(p) {
  p.equity = p.equity || {dates: [], series: {}};
  p.equity.series = p.equity.series || {};
  const keys = Object.keys(p.equity.series);
  chart('btChartEquity', {
    grid: { left: 52, right: 18, top: 32, bottom: 34 },
    tooltip: { trigger: 'axis', backgroundColor: TIP_BG, borderColor: TIP_BORDER,
      textStyle: { color: TIP_FG, fontSize: 12 },
      valueFormatter: v => (v === null ? '—' : Number(v).toFixed(4)) },
    legend: { data: keys, textStyle: { color: '#a9b6c8', fontSize: 10.5 },
      top: 0, itemWidth: 15, itemHeight: 8, type: 'scroll' },
    xAxis: { type: 'category', data: p.equity.dates, ...AX,
      axisLabel: { ...AX.axisLabel, hideOverlap: true } },
    yAxis: { type: 'value', scale: true, ...AX,
      axisLabel: { ...AX.axisLabel, formatter: v => v.toFixed(2) } },
    dataZoom: [{ type: 'inside' }, { type: 'slider', height: 15, bottom: 4,
      borderColor: TIP_BORDER, fillerColor: 'rgba(74,158,255,.12)',
      handleStyle: { color: '#4a9eff' }, textStyle: { color: '#6f7f96', fontSize: 9 } }],
    series: keys.map(k => ({
      name: k, type: 'line', data: p.equity.series[k], showSymbol: false,
      lineStyle: btLineStyle(k),
    }))
  });
}

function drawBtHealth(p) {
  p.health = p.health || {dates: []};
  p.meta = p.meta || {};
  p.meta.thresholds = p.meta.thresholds || {};
  const h = p.health, th = p.meta.thresholds;
  chart('btChartHealth', {
    grid: { left: 52, right: 46, top: 32, bottom: 30 },
    tooltip: { trigger: 'axis', backgroundColor: TIP_BG, borderColor: TIP_BORDER,
      textStyle: { color: TIP_FG, fontSize: 12 } },
    legend: { data: ['健康分', '持仓'], textStyle: { color: '#a9b6c8', fontSize: 11 },
      top: 0, itemWidth: 15, itemHeight: 8 },
    xAxis: { type: 'category', data: h.dates, ...AX,
      axisLabel: { ...AX.axisLabel, hideOverlap: true } },
    yAxis: [
      { type: 'value', min: -1, max: 1, ...AX,
        name: '健康分', nameTextStyle: { color: '#6f7f96', fontSize: 10 } },
      { type: 'value', min: 0, max: 1, splitLine: { show: false },
        axisLine: { lineStyle: { color: '#2f3b4d' } },
        axisLabel: { color: '#6f7f96', fontSize: 10 } },
    ],
    dataZoom: [{ type: 'inside' }],
    series: [
      { name: '健康分', type: 'line', data: h.score, showSymbol: false,
        lineStyle: { width: 1.5, color: PAL[0] },
        markLine: {
          symbol: 'none', silent: true,
          data: [
            { yAxis: th.exit, lineStyle: { color: DOWN, type: 'dashed', width: 1 },
              label: { color: DOWN, fontSize: 9.5, position: 'insideStartTop',
                formatter: '卖出线 ' + th.exit } },
            { yAxis: th.enter, lineStyle: { color: UP, type: 'dashed', width: 1 },
              label: { color: UP, fontSize: 9.5, position: 'insideStartBottom',
                formatter: '买入线 ' + th.enter } },
          ],
        } },
      { name: '持仓', type: 'line', step: 'end', data: h.position, yAxisIndex: 1,
        showSymbol: false, lineStyle: { width: 1.4, color: PAL[3] },
        areaStyle: { color: 'rgba(240,160,32,.12)' } },
    ]
  });
}

function renderBtKpis(p) {
  const main = p.metrics.find(x => x['方案'] && x['方案'].includes('健康')) || p.metrics[0];
  const nm = main['方案'];
  // ★ 净贡献 / 平均仓位 / 对照必须取**这一行自己的**值，不能拿主策略的。
  // 早先的实现：指标取「拟合健康决策」行，但 tc 与对照取的是
  // "择时策略(融合)"的 —— 两个不同方案的数被拼在同一张卡上。
  // 平均仓位 100% 的门控配 45% 的对照，会出现"择时贡献"看起来很大的假象。
  const tc = (p.summary.timing_contrib_all || {})[nm]
    || p.summary.timing_contrib || {};
  const posAll = p.summary.avg_position_all || {};
  const ctrlAll = p.summary.controls || {};
  const avgPos = (nm in posAll) ? posAll[nm] : p.summary.avg_position;
  const ctrlName = ctrlAll[nm] || p.summary.control_name;
  const cards = [
    { lb: mh('ann_return', '年化收益'), vl: fmtPctSign(main['年化收益'], 1),
      sb: `${mh('timing_contrib', '择时贡献')} ${fmtPctSign(tc['年化收益'])}`,
      cls: main['年化收益'] > 0 ? 'good' : 'bad' },
    { lb: mh('sharpe', '夏普比率'), vl: fmtNum(main['夏普'], 2),
      // N-03：几何夏普与算术夏普分开显示。旧页面只给一个"夏普"，
      // 而它是用几何年化收益算的，与业界默认口径不可直接对照。
      sb: `${mh('sharpe_arith', '算术夏普')} ` +
          `${p.summary.sharpe_arithmetic ?? main['算术夏普'] ?? '—'}`
          + `（几何 ${fmtNum(main['夏普'], 2)}）` },
    { lb: mh('max_dd', '最大回撤'), vl: fmtPct(main['最大回撤'], 1),
      sb: `${mh('timing_contrib', '择时改善')} ${fmtPctSign(tc['最大回撤'])}`, cls: 'bad' },
    { lb: mh('calmar', 'Calmar'), vl: fmtNum(main['Calmar'], 2),
      sb: `${mh('timing_contrib', '择时贡献')} ${fmtSign(tc['Calmar'], 2)}` },
    { lb: mh('avg_pos', '平均仓位'), vl: fmtPct(avgPos, 0),
      sb: `${mh('control', '对照')} ${escapeHtml(ctrlName)}` },
    { lb: mh('turnover', '年化换手'), vl: fmtNum(p.summary.turnover, 2),
      sb: '单边换手倍数' },
    { lb: mh('rank_ic', 'RankIC'), vl: fmtNum(p.summary.ic, 3),
      sb: `${mh('icir', 'ICIR')} ${fmtNum(p.summary.icir, 2)}` },
    // N-02：胜率的分母口径必须一起给。旧页面只显示"99.17%"，
    // 用户无从知道其中有多少是根本没有前瞻标签的天数。
    { lb: mh('win_rate', '多头胜率'), vl: fmtPct(p.summary.win_long, 1),
      sb: `有效标签 ${p.summary.n_valid_label ?? '—'} 天`
          + `（已剔除尾部无前瞻收益的天数）` },
  ];
  $('btKpis').innerHTML = cards.map(x => `
    <div class="kpi ${x.cls || ''}"><div class="lb">${x.lb}</div>
    <div class="vl">${x.vl}</div><div class="sb">${x.sb}</div></div>`).join('');
}

function renderBtMetrics(p) {
  const cols = [mh('ann_return', '年化收益'), mh('ann_vol', '年化波动'),
    mh('sharpe', '夏普'), mh('sharpe_arith', '算术夏普'),
    mh('max_dd', '最大回撤'), mh('calmar', 'Calmar'),
    mh('monthly_win', '月胜率'), mh('cumulative', '累计收益')];
  const html = `<thead><tr><th class="l">方案</th>${cols.map(c => `<th>${c}</th>`).join('')}
    </tr></thead><tbody>` +
    p.metrics.map(x => {
      const main = x['方案'] && x['方案'].includes('健康');
      return `<tr ${main ? 'class="sel"' : ''}>
        <td class="l">${escapeHtml(x['方案'])}</td>
        <td style="color:${colOf(x['年化收益'])}">${fmtPctSign(x['年化收益'], 1)}</td>
        <td>${fmtPct(x['年化波动'], 1)}</td>
        <td>${fmtNum(x['夏普'], 2)}</td>
        <td>${fmtNum(x['算术夏普'], 2)}</td>
        <td style="color:${DOWN}">${fmtPct(x['最大回撤'], 1)}</td>
        <td>${fmtNum(x['Calmar'], 2)}</td>
        <td>${fmtPct(x['月胜率'], 0)}</td>
        <td style="color:${colOf(x['累计收益'])}">${fmtPctSign(x['累计收益'], 1)}</td>
      </tr>`;
    }).join('') + '</tbody>';
  $('btMetrics').innerHTML = html;
}

function renderBtTrades(p) {
  let body;
  if (!p.trades.length) {
    // 零交易必须区分「信号判断为一直持有」和「阈值根本够不到」——
    // 后者意味着该方案 ≡ 买入持有，它与对照的差额只是仓位差。
    const hs = p.meta.health_stats || {};
    let why;
    if (hs.unreliable_ratio > 0.5) {
      why = `拟合不可信天数占 <b>${fmtPct(hs.unreliable_ratio, 0)}</b>`
        + `（R² 中位 ${fmtNum(hs.r2_median, 2)} &lt; 0.5，合成基准解释不了这只基金），`
        + '<b>门控已停用</b>';
    } else if (hs.gap_to_exit != null) {
      why = `健康分历史最低 <b>${fmtNum(hs.min, 2)}</b>，离场线 ${fmtNum(hs.exit, 2)}，`
        + `还差 <b>${fmtNum(hs.gap_to_exit, 2)}</b>，未触及阈值`;
    } else {
      why = '健康分未触及离场阈值';
    }
    body = `<tr><td colspan="5" style="color:var(--fg3);text-align:left">
      该区间内<b>零交易</b>：${why}，全程持有。<br>
      <span style="color:var(--fg2)">因此本方案 ≡ 买入持有，
      绩效差异只来自仓位水平，<b>不构成择时能力的证据</b>。</span></td></tr>`;
  } else {
    body = p.trades.map(t => {
      const buy = t.action === '买入';
      return `<tr>
        <td class="l">${escapeHtml(t.date)}</td>
        <td class="l">${escapeHtml(t.exec_date)}</td>
        <td style="color:${buy ? UP : DOWN};font-weight:600">${buy ? '买入 ▲' : '卖出 ▼'}</td>
        <td>${fmtNum(t.health, 2)}</td>
        <td class="l" style="color:var(--fg2)">${escapeHtml(t.reason || '—')}</td>
      </tr>`;
    }).join('');
  }
  $('btTrades').innerHTML =
    `<thead><tr><th class="l">决策日</th><th class="l">执行日(次日)</th>
      <th>动作</th><th>健康分</th><th class="l">触发原因</th></tr></thead>
     <tbody>${body}</tbody>`;
}

// ==================================================================== 自适应
let rzT = null;
window.addEventListener('resize', () => {
  clearTimeout(rzT);
  rzT = setTimeout(() => {
    Object.values(S.charts).forEach(c => { if (c && !c.isDisposed()) c.resize(); });
  }, 140);
});
document.addEventListener('visibilitychange', () => {
  pagePaused = document.hidden;
  if (!document.hidden) Object.values(S.charts).forEach(c => { if (c && !c.isDisposed()) c.resize(); });
});
