/* 股票与指数工作区：入口切换、请求状态和市场图表。 */
'use strict';
var API = '/api/v1';
window.MarketApp = (() => {
  const el = id => document.getElementById(id);
  const views = { stock: {}, index: {}, fund: {} };
  const charts = new Map();
  let activeTask = null;
  let kind = 'stock', catalog, fund, requestData, alert, result = null, chartType = 'candlestick';
  const pct = value => value == null ? '—' : (value * 100).toFixed(2) + '%';
  const num = value => value == null ? '—' : Number(value).toLocaleString('zh-CN', { maximumFractionDigits: 2 });
  const date = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  function status(message, error = false) {
    el('marketStatus').hidden = !message;
    el('marketStatus').textContent = message || '';
    el('marketStatus').classList.toggle('is-error', error);
  }
  function switchKind(next) {
    if (!views[next] || (catalog && next === kind && el('marketStart').value)) return;
    views[kind] = { code: el('codeInput').value, result,
      start: el('marketStart').value, end: el('marketEnd').value,
      adjust: el('marketAdjust').value, benchmark: el('marketBenchmark').value };
    if (fund.invalidate) fund.invalidate();
    kind = next;
    document.title = 'Market Research · ' + ({stock: '股票', fund: '基金', index: '指数'}[kind] || '研究');
    result = views[kind].result || null;
    charts.forEach(c => c.dispose()); charts.clear();
    document.querySelectorAll('[data-asset]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.asset === kind)));
    el('marketView').hidden = kind === 'fund';
    el('fundView').hidden = kind !== 'fund';
    el('main').hidden = kind !== 'fund' || !fund.hasResult();
    el('empty').hidden = kind !== 'fund' || fund.hasResult();
    el('progressWrap').hidden = true;
    // 两个视图高度不同，切换后若停在旧偏移会看到空白或页面被压缩，统一回到顶部
    if (window.scrollY > 0) window.scrollTo({ top: 0, behavior: 'auto' });
    el('runBtn').disabled = false;
    el('marketRecalculate').disabled = el('marketRefresh').disabled = false;
    el('fundApply').disabled = false;
    el('runBtn').removeAttribute('aria-busy');
    alert(null); status(null);
    setBusy(!!activeTask);
    el('codeInput').value = views[kind].code || '';
    el('codeInput').placeholder = kind === 'fund' ? '基金代码，如 110022' : kind === 'stock' ? '股票代码，如 600519' : '指数代码，如 sh000300';
    const items = kind === 'fund' ? catalog.known_funds : kind === 'stock' ? catalog.assets.stocks : catalog.assets.indices;
    el('presetSel').replaceChildren(new Option('— 示例 —', ''), ...items.map(x => new Option(`${x.code} ${x.name}`, x.code)));
    el('presetSel').setAttribute('aria-label', kind === 'fund' ? '示例基金' : kind === 'stock' ? '示例股票' : '示例指数');
    el('presetSel').title = kind === 'fund' ? '示例基金' : kind === 'stock' ? '示例股票' : '示例指数';
    // 自选列表与 ☆/★ 依赖当前代码，必须放在 codeInput 回填之后
    if (fund.renderWatchlist) fund.renderWatchlist();
    if (kind === 'fund') {
      if (fund.hasResult()) fund.show();
      return;
    }
    const today = date(new Date());
    el('marketStart').max = today; el('marketEnd').max = today;
    el('marketStart').value = views[kind].start || date(new Date(new Date().setFullYear(new Date().getFullYear() - 1)));
    el('marketEnd').value = views[kind].end || today;
    el('marketAdjust').value = views[kind].adjust ?? 'qfq';
    el('marketBenchmark').value = views[kind].benchmark || 'sh000300';
    const stock = kind === 'stock';
    el('adjustField').hidden = !stock;
    el('marketTitle').textContent = stock ? '股票分析' : '指数观察';
    el('marketEyebrow').textContent = stock ? 'EQUITY RESEARCH' : 'INDEX RESEARCH';
    el('marketSubtitle').textContent = stock ? '从价格、成交与风险，观察一只股票。' : '从市场基准出发，观察长期走势与风险。';
    el('marketEmptyTitle').textContent = stock ? '选择一只股票，展开分析' : '选择一个指数，观察市场';
    el('marketExamples').replaceChildren(...items.slice(0, 4).map(item => {
      const button = document.createElement('button'); button.type = 'button'; button.className = 'market-example';
      const name = document.createElement('strong'); name.textContent = item.name;
      const code = document.createElement('span'); code.textContent = item.code;
      button.append(name, code); button.onclick = () => { el('codeInput').value = item.code; submit(item.code); };
      return button;
    }));
    el('marketEmpty').hidden = !!result; el('marketResult').hidden = !result;
    if (result) render(result);
  }
  function setBusy(busy) {
    el('marketCancel').hidden = !busy;
    el('marketRecalculate').disabled = el('marketRefresh').disabled = busy;
    if (kind !== 'fund') {
      el('runBtn').disabled = busy;
      el('runBtn').setAttribute('aria-busy', String(busy));
    }
  }
  async function request(path, options = {}, retry = false) {
    for (let attempt = 0; ; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      try { return await requestData(path, {...options, signal: controller.signal}); }
      catch (error) {
        // 队列忙 / 任务过期 / 状态冲突重试也无意义，只会加重后端负担。
        if (!retry || attempt >= 2 || (error && [404, 409, 429].includes(error.status))) throw error;
      } finally { clearTimeout(timer); }
      await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1)));
    }
  }
  async function cancel() {
    const task = activeTask;
    if (!task) return;
    task.cancelRequested = true;
    if (!task.id) { status('正在等待任务编号，收到后将取消…'); return; }
    try {
      await request(API + '/job/' + task.id + '/cancel', {method: 'POST'});
      if (activeTask !== task) return;
      activeTask = null; setBusy(false); status('任务已取消。');
    } catch (error) {
      task.cancelRequested = false;
      if (kind !== 'fund') status('取消失败：' + error.message + '；可再次点击取消。', true);
    }
  }
  async function submit(code, refresh = false) {
    if (kind === 'fund') return;
    if (activeTask) { status('已有市场分析任务在运行，请等待完成或取消。', true); return; }
    code = code.trim();
    if (!/^(?:(?:sh|sz|bj))?\d{6}$/i.test(code)) { status('请输入正确的证券代码，例如 600519 或 sh000300。', true); return; }
    const form = el('marketFilters');
    if (!form.reportValidity()) return;
    if (el('marketStart').value >= el('marketEnd').value) { status('开始日期需早于结束日期。', true); return; }
    if (Date.parse(el('marketEnd').value) - Date.parse(el('marketStart').value) < 30 * 86400000) { status('分析区间最短需 30 个自然日，请扩大区间。', true); return; }
    const body = {kind, code, start: el('marketStart').value, end: el('marketEnd').value,
      adjust: el('marketAdjust').value, benchmark: el('marketBenchmark').value, refresh};
    const task = {id: null, cancelRequested: false};
    activeTask = task; setBusy(true);
    status(`正在读取 ${code} 的日线行情…`);
    try {
      const submission = await request(API + '/market/analyze', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
      task.id = submission.job_id;
      if (task.cancelRequested) await cancel();
      for (let polls = 0; polls < 1200 && activeTask === task; polls++) {
        await new Promise(resolve => setTimeout(resolve, polls > 200 ? 2000 : 700));
        // 后台标签页暂停轮询；等待不消耗 polls 额度（pagePaused 由 app.js 维护）。
        while (typeof pagePaused !== 'undefined' && pagePaused) {
          await new Promise(resolve => setTimeout(resolve, 1000));
          if (activeTask !== task) return;
        }
        if (activeTask !== task) return;
        const job = await request(API + '/job/' + task.id, {}, true);
        if (activeTask !== task) return;
        if (job.status === 'error') { activeTask = null; throw new Error(job.error); }
        if (kind === body.kind) status(`${code} · ${job.stage} · ${Math.round((job.progress || 0) * 100)}%`);
        if (job.status === 'done') {
          const response = await request(API + '/result/' + task.id, {}, true);
          if (activeTask !== task) return;
          activeTask = null;
          if (kind !== body.kind) { views[body.kind].result = response.result; return; }
          result = response.result; render(result);
          const changed = body.start !== el('marketStart').value || body.end !== el('marketEnd').value
            || body.adjust !== el('marketAdjust').value || body.benchmark !== el('marketBenchmark').value;
          status(changed ? '设置已更改，当前图表对应提交时的设置；点击「应用区间」更新结果。' : null); return;
        }
      }
      if (activeTask === task) throw new Error('等待超时；任务可能仍在后台运行，可取消后重试。');
    } catch (error) {
      if (task.cancelRequested && activeTask !== task) return;
      if (!task.id && activeTask === task) activeTask = null;
      if (kind !== 'fund') status('分析失败：' + error.message + (activeTask === task ? '；可取消任务后重试。' : ''), true);
    } finally {
      setBusy(!!activeTask);
    }
  }
  const DARK_THEME = document.documentElement.dataset.theme === 'dark';
  const CHART_COLORS = DARK_THEME ? ['#71afff', '#d5b76d', '#a1b0c6', '#55bfa4'] : ['#1769aa', '#b8730a', '#718592', '#0f8a5f'];
  const CHART_FG = DARK_THEME ? '#8796ab' : '#718592';
  const CHART_LINE = DARK_THEME ? '#2f3b4d' : '#c2d0da';
  const CHART_SPLIT = DARK_THEME ? '#232d3b' : '#e4ebf0';
  const TIP_BG = DARK_THEME ? '#1b2431' : '#ffffff';
  const TIP_BORDER = DARK_THEME ? '#2f3b4d' : '#c2d0da';
  const TIP_FG = DARK_THEME ? '#e6edf6' : '#17242d';
  const CANDLE_UP = DARK_THEME ? '#ef4a4a' : '#d93025';
  const CANDLE_DOWN = DARK_THEME ? '#12b886' : '#0f8a5f';
  function plot(id, dates, series, percent = false, extra = {}) {
    if (!charts.has(id)) charts.set(id, echarts.init(el(id)));
    charts.get(id).setOption({ animation: false, color: CHART_COLORS,
      backgroundColor: 'transparent', tooltip: {trigger: 'axis', backgroundColor: TIP_BG, borderColor: TIP_BORDER, textStyle: {color: TIP_FG, fontSize: 12}},
      legend: {textStyle: {color: CHART_FG}, top: 0},
      grid: {left: 65, right: 22, top: 38, bottom: 60},
      xAxis: {type: 'category', data: dates, boundaryGap: true, axisLabel: {color: CHART_FG}, axisLine: {lineStyle: {color: CHART_LINE}}},
      yAxis: {type: 'value', scale: true, axisLabel: {color: CHART_FG, formatter: percent ? v => (v * 100).toFixed(0) + '%' : undefined}, splitLine: {lineStyle: {color: CHART_SPLIT}}},
      dataZoom: [{type: 'inside'}, {type: 'slider', height: 16, bottom: 6, borderColor: CHART_LINE}], series, ...extra }, true);
  }
  const line = (name, data, extra = {}) => ({name, type: 'line', data, symbol: 'none', connectNulls: false, ...extra});
  function price() {
    const s = result.series;
    document.querySelectorAll('[data-chart]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.chart === chartType)));
    const technical = result.technical;
    const markers = technical ? technical.signals.map(signal => ({name: signal.type === 'buy' ? '关注' : '警戒', coord:[signal.date,signal.close], value:signal.type === 'buy' ? '关' : '警', itemStyle:{color:signal.type === 'buy' ? '#c88869' : '#558d7e'}})) : [];
    const base = chartType === 'line' ? line('收盘', s.close) : {name: '日线', type: 'candlestick', data: s.candles, itemStyle: {color: CANDLE_UP, color0: CANDLE_DOWN, borderColor: CANDLE_UP, borderColor0: CANDLE_DOWN}};
    base.markPoint = {symbol:'pin',symbolSize:30,data:markers,label:{fontSize:10}};
    const bands = [];
    if (technical) {
      const byDate = new Map(technical.series.dates.map((d,i)=>[d,i]));
      for (const [key,name] of [['boll_upper','布林上轨'],['boll_lower','布林下轨']]) bands.push(line(name,s.dates.map(d=>byDate.has(d)?technical.series[key][byDate.get(d)]:null),{lineStyle:{type:'dashed',width:1,opacity:.65}}));
    }
    plot('marketPrice', s.dates, [base, ...Object.entries(s.ma).map(([n, data]) => line('MA' + n, data)), ...bands]);
  }
  function renderTechnical(data) {
    const t = data.technical;
    el('stockTechnical').hidden = !t; el('stockIndicatorCharts').hidden = !t;
    if (!t) return;
    const part = (tag,text,cls) => {const e=document.createElement(tag);e.textContent=text;if(cls)e.className=cls;return e;};
    el('technicalAsOf').textContent = `信号日 ${t.as_of} · 收盘后`;
    el('technicalTrend').textContent = t.trend;
    el('technicalAction').textContent = t.action;
    el('technicalScore').textContent = t.ready ? `规则趋势分 ${t.score} / 100 · 分数不是上涨概率` : '趋势合成至少需要 65 根日线';
    el('technicalReasons').replaceChildren(...t.reasons.map(text=>part('li',text)));
    el('technicalConflict').hidden = !t.conflict;
    el('technicalConflict').textContent = t.conflict || '';
    const l=t.latest;
    el('technicalMetrics').replaceChildren(...[
      ['RSI14',num(l.rsi),'30 / 70 为观察阈值'],['MACD 柱',num(l.macd),'2 × (DIF − DEA)'],
      ['ATR14',num(l.atr),`约为收盘价 ${pct(t.levels.atr_distance)}`],['成交量比',l.volume_ratio==null?'—':num(l.volume_ratio)+' 倍','对比此前 20 日均量'],
    ].map(([label,value,note])=>{const box=part('div','');box.append(part('span',label),part('strong',value),part('small',note));return box;}));
    const context=t.context, values=context?.latest || {};
    el('technicalContext').replaceChildren(...(context ? [
      ['基准环境',context.environment,context.benchmark],
      ['相对基准 · 20日',pct(values.relative20),`60日 ${pct(values.relative60)}`],
      ['ADX14',num(values.adx),'趋势强度，不表示涨跌方向'],
      ['ATR 历史分位',pct(values.atr_percentile),`布林带宽分位 ${pct(values.bandwidth_percentile)}`],
      ['成交确认',values.volume_ratio==null?'—':num(values.volume_ratio)+' 倍',`成交额比 ${num(values.amount_ratio)} · 换手率比 ${num(values.turnover_ratio)}`],
    ].map(([label,value,note])=>{const box=part('div','');box.append(part('span',label),part('strong',value),part('small',note));return box;}) : []));
    el('technicalContextNote').textContent = context ? context.note + ' 缺失数据以 — 显示；相对比较本身时强弱为零。' : '';
    const execution = t.execution;
    el('technicalExecutionNote').textContent = execution?.note || '历史结果未包含成交诊断，请重新分析。';
    if(execution?.calendar_source) {
      const c=execution.calendar_source;
      el('technicalExecutionNote').textContent += ` 会话来源：${c.source} · 版本 ${c.version || '未知'} · 覆盖 ${c.coverage_start || '未知'} 至 ${c.coverage_end || '未知'}。`;
    }
    el('technicalExecution').replaceChildren(...Object.entries(execution?.strategies || {}).map(([key,rows])=>{
      const box=part('article','','forecast-block');box.append(part('h5',key==='rules'?'原技术规则':'同区间买入持有'));
      for(const row of rows) {
        box.append(part('strong',`单边费用 ${row.fee_bps} bp · 滑点 ${row.slippage_bps} bp`),
          part('p',`净收益 ${pct(row.net_return)} · 最大回撤 ${pct(row.max_drawdown)}`),
          part('p',`成交 ${row.fills} 次 · 闭合交易 ${row.closed_trades} 笔 · 胜率 ${pct(row.win_rate)} · 盈亏比 ${num(row.payoff_ratio)}`),
          part('p',`年化双边换手 ${num(row.annual_turnover)} 倍 · 平均仓位 ${pct(row.average_exposure)} · 未成交 ${row.blocked_count} 次`),
          part('p',row.open_position?'期末仍持有，未计未来卖出费用；未闭合交易不计胜率。':'期末无持仓。'));
        if(row.exposure_control?.matched)box.append(part('p',`仓位匹配被动对照 · 净收益 ${pct(row.exposure_control.net_return)} · 策略收益差 ${pct(row.exposure_control.excess_net_return)} · 事后诊断，不是可执行配置`));
      }
      if(rows.length){
        const r=rows[0], n=r.n_sessions, coverage=r.constraint_coverage;
        box.append(part('p',`${n} 个会话 · ${r.calendar_verified?'已提供日历':'未核对交易日历'} · 成交量覆盖 ${coverage.volume}/${n} · 涨停价覆盖 ${coverage.limit_up}/${n} · 跌停价覆盖 ${coverage.limit_down}/${n}`));
        if(r.constraint_data_available===false)box.append(part('p','未接入涨跌停 / 停牌 / 成交权限数据：未知约束按可成交假设处理，上述净收益、胜率与回撤不能作为真实可执行性证据。'));
        for(const note of r.assumptions)box.append(part('p',note));
      }
      return box;
    }));
    el('technicalModelExecution').replaceChildren(...t.forecasts.map(f=>{
      const box=part('article','','forecast-block'), comparison=f.execution_comparison;
      box.append(part('h5',`${f.horizon}日概率 · 原模型 / 候选 / 持有`));
      if(comparison?.status!=='evaluated') {box.append(part('p','缺少共同预测或后续成交会话，暂不比较。'));return box;}
      box.append(part('p',`${comparison.start} — ${comparison.end} · 共同预测 ${comparison.n_common_predictions} 日 · 区间内无共同预测 ${comparison.missing_prediction_sessions} 日`));
      for(let i=0;i<comparison.strategies.base.length;i++) {
        const standard=comparison.strategies.base[i];
        box.append(part('strong',`单边费用 ${standard.fee_bps} bp · 滑点 ${standard.slippage_bps} bp`));
        for(const [key,name] of [['base','原模型'],['candidate','新增特征候选'],['buy_hold','买入持有']]) {
          const row=comparison.strategies[key][i];
          box.append(part('p',`${name} · 净收益 ${pct(row.net_return)} · 回撤 ${pct(row.max_drawdown)} · 成交 ${row.fills} 次 · 闭合 ${row.closed_trades} 笔 · 胜率 ${pct(row.win_rate)} · 平均仓位 ${pct(row.average_exposure)}`));
          if(row.exposure_control?.matched)box.append(part('p',`${name}仓位匹配对照 · 净收益 ${pct(row.exposure_control.net_return)} · 收益差 ${pct(row.exposure_control.excess_net_return)} · 事后匹配，不证明未来择时能力`));
          if(row.open_position)box.append(part('small',`${name}期末未平仓，未计未来卖出成本。`));
        }
      }
      if(!comparison.sample_sufficient)box.append(part('p','共同预测不足20日，仅展示账户路径，不判断模型优劣。'));
      const sample=comparison.strategies.base[0];
      box.append(part('p',sample.calendar_verified?'使用已提供的会话日历；仍需核对历史成交约束。':'未核对交易日历；缺失涨跌停/权限信息按可成交假设。'));
      box.append(part('p',comparison.note));
      return box;
    }));
    el('technicalValidation').replaceChildren(...t.forecasts.map(f=>{
      const box=part('article','','forecast-block'), c=f.comparison;
      box.append(part('h5',`${f.horizon}日 · 原模型 / 候选模型`));
      if(!c?.n){box.append(part('p','共同成熟样本不足，暂不比较。'));return box;}
      box.append(part('p',`${c.n} 笔 · ${c.start} — ${c.end}`),
        part('p',`方向准确率 ${pct(c.base.accuracy)} / ${pct(c.candidate.accuracy)}`),
        part('p',`Brier ${c.base.brier.toFixed(4)} / ${c.candidate.brier.toFixed(4)} · 改善 ${c.brier_improvement.toFixed(4)}`),
        part('p',c.ok?'达到展示样本门槛，仍需独立测试验证。':'少于20笔，不判断候选优劣。'));
      box.append(part('p',`候选当前上涨概率 ${pct(f.candidate?.probability)} · 仅作对照`));
      const regimeNames={strong:'基准偏强',weak:'基准偏弱',mixed:'分歧 / 震荡',unknown:'环境未知'};
      for(const row of c.regimes || []) {
        box.append(part('p',`${regimeNames[row.regime]} · ${row.n}笔` + (row.n ? ` · Brier ${row.base.brier.toFixed(4)} / ${row.candidate.brier.toFixed(4)}` : '') + (row.ok ? '' : ' · 样本不足20笔')));
      }
      for(const key of ['base','candidate']) {
        box.append(part('strong',key==='base'?'原模型概率分组':'候选模型概率分组'));
        for(const bin of c[key].calibration) box.append(part('p',`${pct(bin.lower)}～${pct(bin.upper)} · ${bin.n}笔 · 平均预测 ${pct(bin.probability)} / 实际上涨 ${pct(bin.frequency)}`));
      }
      return box;
    }));
    const basis=kind==='index'?'指数点位':data.meta.adjust==='hfq'?'后复权':data.meta.adjust==='qfq'?'前复权':'不复权';
    el('technicalLevels').replaceChildren(...[
      ['前 20 日低点',t.levels.support],['前 20 日高点',t.levels.resistance],['风控观察线 · 收盘 − 2ATR',t.levels.atr_stop_reference],
    ].map(([label,value])=>{const box=part('p','');box.append(part('span',label),part('strong',num(value)));return box;}),part('small',`${basis}坐标；支撑/阻力可能失效，观察线不保证成交，也不是基于持仓成本的止损。`));
    el('stockForecasts').replaceChildren(...t.forecasts.map(f=>{
      const box=part('article','','forecast-block');box.append(part('h5',`${f.horizon} 个交易日后 · 方向估计`));
      if(!f.ok){box.append(part('strong','样本不足'),part('p',f.reason+' 可等待数据中心补齐历史后重试。'));return box;}
      const e=f.evaluation;
      box.append(part('strong',pct(f.probability)),part('p','模型估计上涨概率 · 当前收盘至未来收盘'));
      const evidenceText={not_computable:'不可计算',insufficient:'评估不足',
        historical_diagnostic:'历史诊断可用',independent_verification_pending:'独立验证待完成'};
      box.append(part('span',evidenceText[e.evidence_state] ||
        (!e.ok?'验证样本不足':e.advantage?'历史 Brier 优于频率基准':'历史 Brier 未优于频率基准'),'forecast-verdict'));
      if(e.n){box.append(part('p',`历史 ${e.n} 笔非重叠评估 · 方向准确率 ${pct(e.accuracy)} / 基准 ${pct(e.baseline_accuracy)}`),part('p',`Brier ${e.brier.toFixed(3)} / 基准 ${e.baseline_brier.toFixed(3)} · 越小越好`),part('small',`${e.start} — ${e.end}`));}
      else box.append(part('p','所选区间尚无成熟评估标签。'));
      box.append(part('small',`训练 ${f.training_rows} 个已成熟样本；概率未单独校准。`)); return box;
    }));
    el('technicalRules').textContent=t.rules;
    const sigTotal = (t.signal_total === undefined) ? t.signals.length : t.signal_total;
    const sigCut = t.signals_truncated || 0;
    el('stockSignalNote').textContent = '收盘后首次满足时记录；连续满足不会每天重复。记录不代表已成交。'
      + `当前观察窗口共 ${sigTotal} 次` + (sigCut ? `，其中 ${sigCut} 次因展示上限未列出（非数据缺失）。` : '，均已列出。');
    el('technicalNotices').replaceChildren(...t.notices.map(text=>part('li',text)));
    const series=t.series;
    plot('stockMacd',series.dates,[line('DIF',series.dif),line('DEA',series.dea),{name:'MACD',type:'bar',data:series.macd.map(v=>({value:v,itemStyle:{color:v>=0?'#c88869':'#558d7e'}}))}]);
    plot('stockRsi',series.dates,[line('RSI14',series.rsi,{markLine:{symbol:'none',silent:true,label:{color:'#aabbbf'},lineStyle:{color:'#7d8f95',type:'dashed'},data:[{yAxis:30},{yAxis:70}]}})],false,{yAxis:{type:'value',min:0,max:100,axisLabel:{color:'#8796ab'},splitLine:{lineStyle:{color:'#25343c'}}}});
    el('stockSignalHistory').replaceChildren(...(t.signals.length?t.signals.map(signal=>{const row=part('div','','signal-row');row.append(part('time',signal.date),part('span',signal.label),part('span',`收盘 ${num(signal.close)}`),part('span',`趋势分 ${signal.score}`));return row;}):[part('p','当前区间没有首次满足的规则条件。','note')]));
  }
  function renderCrossMarket(block) {
    const panel = el('marketCrossPanel');
    panel.hidden = !block || !block.ok;
    if (panel.hidden) return;
    const part = (tag, text, cls) => {const e=document.createElement(tag);e.textContent=text;if(cls)e.className=cls;return e;};
    const cov = block.notes.join(' ');
    el('marketCrossAsOf').textContent = `${block.window.n_domestic_returns} 个本地交易日 · ${block.rule_version}`;
    el('marketCrossBody').replaceChildren(...(block.items || []).map(item => {
      const tr = document.createElement('tr');
      const labels = {tailwind:'顺风',headwind:'逆风',mixed:'不判断',unavailable:'数据不足'};
      const signal = labels[item.signal] || '—';
      for (const text of [item.name, num(item.corr_lag_60), num(item.corr_lag_120),
        num(item.corr_same_60), item.latest_us_date || '—', signal]) tr.append(part('td', text));
      const last = tr.lastElementChild;
      if (item.signal === 'tailwind') last.className = 'signal-tailwind';
      if (item.signal === 'headwind') last.className = 'signal-headwind';
      last.title = item.hint || cov;
      return tr;
    }));
    el('marketCrossNote').textContent = cov;
  }
  function render(data) {
    el('marketEmpty').hidden = true; el('marketResult').hidden = false;
    const s = data.stats, m = data.meta;
    el('marketExportQuality').disabled = !data.quality;
    const basis = m.adjust === 'qfq' ? '前复权' : m.adjust === 'hfq' ? '后复权' : '不复权';
    el('marketName').textContent = `${data.name} · ${data.code.toUpperCase()}`;
    el('marketMeta').textContent = `${m.start} — ${m.end} · ${m.n_days} 个交易日 · ${kind === 'stock' ? basis : '价格指数'} · ${m.source || '历史日线'}`;
    const resultStatus = el('marketResultStatus');
    const missing = data.completeness?.missing || [];
    const layers = data.status_layers || {};
    resultStatus.hidden = data.status !== 'partial' && !layers.summary;
    resultStatus.textContent = resultStatus.hidden ? '' : [
      data.status === 'partial' ? '部分可用' : null,
      // C3：计算/数据/证据分开写，避免"任务完成"被读成"预测有效"
      layers.computation ? `计算 ${layers.computation}` : null,
      layers.data_quality ? `数据 ${layers.data_quality}` : null,
      layers.assessment ? `证据 ${layers.assessment}` : null,
      layers.registration ? `入账 ${layers.registration}` : null,
      missing.length ? missing.map(item => item.item + '：' + item.reason).join('；') : null,
    ].filter(Boolean).join(' · ');
    if (data.quality) {
      const q = data.quality;
      el('marketMeta').textContent += ` · 请求 ${q.requested_start} — ${q.requested_end}`;
      if (q.fetched_at) el('marketMeta').textContent += ` · 抓取于 ${q.fetched_at}`;
      if (q.calendar_verified) el('marketMeta').textContent += ' · 已对照供应商日历';
    }
    const registration = m.registration || {};
    if (registration.status) {
      el('marketMeta').textContent += registration.status === 'recorded'
        ? ` · 本次入账 ${registration.recorded} 条`
        : ` · 本次未入账（${registration.reason || registration.status}）`;
    }
    el('marketKpis').replaceChildren(...[
      [kind === 'stock' ? '最新收盘价' : '最新收盘点位', num(s.latest), `最近交易日 ${pct(s.change)}`],
      ['区间收益', pct(s.total_return), `年化 ${pct(s.ann_return)}`], ['最大回撤', pct(s.max_drawdown), '区间峰值至谷值'],
      ['年化波动', pct(s.volatility), '按 252 个交易日'], ['距 20 日均线', pct(s.ma20_gap), `距 60 日均线 ${pct(s.ma60_gap)}`],
    ].map(([label, value, note]) => {
      const box = document.createElement('div'); box.className = 'kpi';
      for (const [cls, text] of [['lb', label], ['vl', value], ['sb', note]]) { const part = document.createElement('div'); part.className = cls; part.textContent = text; box.appendChild(part); }
      return box;
    }));
    price();
    renderTechnical(data);
    el('marketPriceNote').textContent = 'MA20 / MA60 / MA120 为简单均线。叠加布林带（20 日均值 ± 2 倍总体标准差）及最近条件标记；样本不足时留空。';
    const series = data.series;
    el('marketVolumeUnit').textContent = `（${m.volume_unit}）`;
    el('marketVolumeNote').textContent = series.volume ? `最近交易日成交量 ${num(s.latest_volume)} ${m.volume_unit}` : '数据源未提供成交量。';
    plot('marketVolume', series.dates, series.volume ? [{name: '成交量', type: 'bar', data: series.volume, itemStyle: {color: '#637d9f'}}] : []);
    const c = data.comparison;
    plot('marketCompare', c.ok ? c.dates : [], c.ok ? [line(data.name, c.asset), line(c.name, c.benchmark)] : []);
    el('marketCompareNote').textContent = c.ok ? `${c.name} · ${c.n_days} 个共同交易日；仅在共同起点归一化。` : '基准数据不足，价格与风险分析仍可查看。';
    el('marketRelative').replaceChildren(...(c.ok ? [
      `相对 ${c.name} 区间收益差 ${pct(c.excess_return)}`, `Beta ${num(c.beta)}`, `日收益相关系数 ${num(c.correlation)}`,
    ] : ['暂无可用的基准比较']).map(text => {const p = document.createElement('p'); p.textContent = text; return p;}));
    renderCrossMarket(data.cross_correlation);
    plot('marketDrawdown', series.dates, [line('回撤', series.drawdown, {areaStyle: {opacity: 0.12}})], true);
    plot('marketVolatility', series.dates, [line('20 日年化波动', series.volatility)], true);
    el('marketNotes').replaceChildren(...data.warnings.map(text => {const li = document.createElement('li'); li.textContent = text; return li;}));
  }
  function init(cat, services) {
    catalog = cat; fund = services.fund; requestData = services.request; alert = services.alert;
    document.querySelectorAll('[data-asset]').forEach(button => {button.onclick = () => switchKind(button.dataset.asset);});
    document.querySelectorAll('[data-chart]').forEach(button => {button.onclick = () => {chartType = button.dataset.chart; if (result) price();};});
    el('marketFilters').onsubmit = event => {event.preventDefault(); submit(el('codeInput').value);};
    el('marketCancel').onclick = cancel;
    el('marketRefresh').onclick = () => result && submit(result.code, true);
    el('marketExportQuality').onclick = () => {
      if (!result?.quality) return;
      const {kind, code, status, completeness, status_layers, quality, meta, cross_correlation} = result;
      downloadJson({kind, code, status, completeness, status_layers: status_layers || null,
        quality, cross_correlation, adjust: meta.adjust, benchmark: meta.benchmark,
        provenance: meta.provenance, evidence: (result.technical?.forecasts || []).map(f => ({
          horizon: f.horizon, evidence_state: f.evidence_state,
          evidence_label: f.evidence_label, n: f.evaluation?.n,
          horizon_basis: f.horizon_basis}))},
      `market_quality_${code}_${quality.actual_end}.json`);
    };
    el('marketFilters').onchange = () => {if (result) status('区间或口径已更改，点击「应用区间」更新结果。');};
    let rzT = null;
    window.addEventListener('resize', () => {
      clearTimeout(rzT);
      rzT = setTimeout(() => charts.forEach(c => c.resize()), 140);
    });
    switchKind('stock');
  }
  return {init, submit, get kind() {return kind;}};
})();
