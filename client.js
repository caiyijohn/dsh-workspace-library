/**
 * dsh-workspace-library browser UI for DSH Web.
 *
 * This is a plain ModuleLoader client module (no build step): one sidebar
 * entry and one main-slot panel. All privileged work happens in the host
 * routes registered by src/knowledge-browser.js.
 */
window.__ModuleLoader__.load({
  id: 'dsh-workspace-library',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useMemo, useRef, useCallback } = React;
    let createPortal = null;
    try { createPortal = require('react-dom').createPortal; } catch {}
    const API = '/api/workspace-library';
    const PAGE_SIZE = 36;

    const CSS = `
.wl-root{--wl-accent:var(--dsw-alias-state-business-primary,#4f46e5);--wl-accent2:#0f9f94;--wl-ink:#172033;--wl-muted:#697386;--wl-line:rgba(124,137,163,.23);--wl-card:var(--dsw-alias-bg-layer-1,#ffffff);--wl-card2:var(--dsw-alias-bg-layer-2,#f5f7fc);--wl-bg:var(--dsw-alias-bg-base,#f4f6fb);--wl-text:var(--dsw-alias-label-primary,#172033);--wl-sub:var(--dsw-alias-label-secondary,#687386);--wl-primary:#4f46e5;--wl-primary-2:#2563eb;--wl-danger:#d14559;--wl-danger-strong:#b83247;--wl-success:#137a53;--wl-warning:#b7791f;--wl-focus-border:color-mix(in srgb,var(--wl-accent) 55%,var(--wl-line));--wl-focus-shadow:0 0 0 3px color-mix(in srgb,var(--wl-accent) 18%,transparent);height:100%;min-height:0;overflow:auto;background:var(--wl-bg);color:var(--wl-text);font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;line-height:1.55;position:relative;scroll-behavior:smooth}
.wl-root *{box-sizing:border-box}.wl-root button,.wl-root input,.wl-root select{font:inherit}.wl-root button{cursor:pointer}.wl-shell{max-width:1240px;margin:0 auto;padding:30px 34px 76px}
.wl-hero{position:relative;isolation:isolate;overflow:hidden;border:1px solid var(--wl-line);border-radius:28px;padding:35px 38px 31px;background:linear-gradient(125deg,color-mix(in srgb,var(--wl-accent) 13%,var(--wl-card)),color-mix(in srgb,var(--wl-accent2) 8%,var(--wl-card)) 56%,var(--wl-card));box-shadow:0 18px 55px rgba(35,48,92,.09)}
.wl-hero:before{content:"";position:absolute;z-index:-1;width:390px;height:390px;right:-80px;top:-200px;border-radius:50%;background:radial-gradient(circle at 35% 35%,color-mix(in srgb,var(--wl-accent) 35%,transparent),transparent 68%);opacity:.8}
.wl-hero:after{content:"";position:absolute;z-index:-1;right:130px;bottom:-190px;width:330px;height:330px;border-radius:50%;background:radial-gradient(circle,color-mix(in srgb,var(--wl-accent2) 23%,transparent),transparent 68%);opacity:.8}
.wl-hero-grid{position:absolute;z-index:-1;inset:0;background-image:linear-gradient(color-mix(in srgb,var(--wl-accent) 8%,transparent) 1px,transparent 1px),linear-gradient(90deg,color-mix(in srgb,var(--wl-accent) 8%,transparent) 1px,transparent 1px);background-size:38px 38px;mask-image:linear-gradient(115deg,transparent 25%,#000 90%);opacity:.5}
.wl-eyebrow{display:flex;align-items:center;gap:9px;font-size:11px;line-height:1.3;font-weight:750;letter-spacing:.16em;color:var(--wl-accent);text-transform:uppercase}.wl-spark{width:8px;height:8px;border-radius:50%;background:var(--wl-accent);box-shadow:0 0 0 5px color-mix(in srgb,var(--wl-accent) 15%,transparent)}
.wl-title-row{display:flex;align-items:flex-start;justify-content:space-between;gap:25px;margin-top:13px}.wl-title-row h1{font-size:clamp(31px,4vw,46px);font-weight:780;line-height:1.12;letter-spacing:-.035em;margin:0;color:var(--wl-text)}.wl-hero-sub{max-width:650px;margin:12px 0 0;color:var(--wl-sub);font-size:14px;line-height:1.75}
.wl-btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:36px;border:1px solid var(--wl-line);border-radius:12px;background:var(--wl-card);color:var(--wl-text);padding:8px 14px;font-size:13px;font-weight:600;line-height:1.25;transition:transform .15s,border-color .15s,background .15s,box-shadow .15s;white-space:nowrap;outline:none}.wl-btn:hover{border-color:color-mix(in srgb,var(--wl-accent) 50%,var(--wl-line));transform:translateY(-1px)}.wl-btn:focus-visible{outline:2px solid var(--wl-accent);outline-offset:2px}.wl-btn:disabled{opacity:.5;cursor:not-allowed;transform:none}.wl-btn.primary{border-color:transparent;background:linear-gradient(120deg,var(--wl-primary),var(--wl-primary-2));color:#fff;box-shadow:0 8px 20px color-mix(in srgb,var(--wl-primary) 28%,transparent)}.wl-btn.ghost{background:color-mix(in srgb,var(--wl-card) 75%,transparent)}.wl-refresh{flex:none}.wl-hero-actions{display:grid;grid-template-columns:repeat(4,minmax(124px,1fr));align-items:stretch;gap:8px;flex:none}.wl-hero-action{height:40px;min-height:40px;padding:0 12px;justify-content:center;gap:7px;min-width:0}.wl-hero-action .wl-action-icon{display:inline-flex;width:16px;height:16px;align-items:center;justify-content:center;flex:none}.wl-hero-action .wl-action-label{flex:none;line-height:1.2}.wl-detailstoggle[aria-expanded="true"]{border-color:color-mix(in srgb,var(--wl-accent) 42%,var(--wl-line));background:color-mix(in srgb,var(--wl-accent) 9%,var(--wl-card));color:var(--wl-accent)}.wl-stats.wl-details{animation:wlDetailsIn .18s ease}@keyframes wlDetailsIn{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:none}}.wl-spin{display:inline-block;width:13px;height:13px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:wlRot .8s linear infinite}@keyframes wlRot{to{transform:rotate(360deg)}}
.wl-runtime{display:flex;flex-wrap:wrap;gap:8px;margin-top:22px}.wl-runtime-top{margin:0 0 20px;justify-content:center}.wl-runtime-pill{display:inline-flex;align-items:center;gap:6px;border:1px solid color-mix(in srgb,var(--wl-accent) 17%,var(--wl-line));border-radius:999px;background:color-mix(in srgb,var(--wl-card) 70%,transparent);padding:5px 10px;font-size:11.5px;color:var(--wl-sub);line-height:1.4;backdrop-filter:blur(8px)}.wl-runtime-pill[data-runtime]{cursor:default}.wl-runtime-pill[data-runtime]:hover{border-color:color-mix(in srgb,var(--wl-accent) 36%,var(--wl-line));background:color-mix(in srgb,var(--wl-card) 90%,transparent)}.wl-dot{width:7px;height:7px;border-radius:50%;background:#2fbf85;flex:none}.wl-dot.green{background:#2fbf85;box-shadow:0 0 0 3px rgba(47,191,133,.14)}.wl-dot.red{background:#e95664;box-shadow:0 0 0 3px rgba(233,86,100,.14)}.wl-dot.gray{background:#8791a2;box-shadow:none}.wl-dot.orange{background:#ff9b42;box-shadow:0 0 0 3px rgba(255,155,66,.15)}.wl-dot.yellow{background:#efc84b;box-shadow:0 0 0 3px rgba(239,200,75,.13);animation:wlBlink 1.15s ease-in-out infinite}@keyframes wlBlink{0%,100%{opacity:1;box-shadow:0 0 0 3px rgba(239,200,75,.15)}50%{opacity:.22;box-shadow:0 0 0 0 rgba(239,200,75,0)}}.wl-runtime-pop{--wl-line:rgba(124,137,163,.23);--wl-card:var(--dsw-alias-bg-layer-1,#ffffff);--wl-text:var(--dsw-alias-label-primary,#172033);--wl-sub:var(--dsw-alias-label-secondary,#687386);position:fixed;z-index:50000;padding:10px 12px;border:1px solid var(--wl-line);border-radius:12px;background:var(--wl-card);box-shadow:0 14px 36px rgba(0,0,0,.32);color:var(--wl-text);font-size:12px;line-height:1.6;text-align:left;pointer-events:none;white-space:normal}.wl-runtime-pop-head{display:flex;align-items:center;gap:7px;font-weight:700;font-size:11.5px;color:var(--wl-sub)}.wl-runtime-pop-status{font-weight:700;font-size:12.5px;margin-top:6px}.wl-runtime-pop-detail{font-size:12px;color:var(--wl-sub);overflow-wrap:anywhere}
.wl-stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px;margin:18px 0}.wl-stat{position:relative;border:1px solid var(--wl-line);border-radius:18px;padding:18px 19px 17px;background:var(--wl-card);box-shadow:0 9px 24px rgba(37,48,88,.045);overflow:hidden}.wl-stat:before{content:"";position:absolute;left:0;top:18px;bottom:18px;width:3px;border-radius:3px;background:linear-gradient(var(--wl-accent),var(--wl-accent2))}.wl-stat-label{font-size:12px;color:var(--wl-sub);font-weight:560}.wl-stat-value{font-size:28px;font-weight:760;line-height:1.35;letter-spacing:-.035em;margin-top:3px;font-variant-numeric:tabular-nums}.wl-stat-note{font-size:11px;color:var(--wl-sub);opacity:.86}
.wl-panel{border:1px solid var(--wl-line);border-radius:21px;background:var(--wl-card);box-shadow:0 12px 32px rgba(34,46,89,.055)}.wl-discover{padding:17px 20px 16px;margin-top:19px}.wl-searchrow{display:flex;gap:10px;align-items:stretch}.wl-searchbox{position:relative;flex:1;min-width:180px}.wl-searchbox svg{position:absolute;left:14px;top:50%;transform:translateY(-50%);opacity:.47;pointer-events:none;color:var(--wl-sub)}.wl-searchbox input{width:100%;height:48px;padding:0 15px 0 43px;color:var(--wl-text);background:var(--wl-card);border:1px solid var(--wl-line);border-radius:12px;outline:none;font-size:14px;transition:border-color .15s,box-shadow .15s}.wl-searchbox input::placeholder{color:var(--wl-sub);opacity:.72}.wl-searchbox input:focus{border-color:var(--wl-focus-border);box-shadow:var(--wl-focus-shadow);background:var(--wl-card)}
.wl-select{height:40px;border:1px solid var(--wl-line);border-radius:11px;padding:0 31px 0 11px;color:var(--wl-text);background:var(--wl-card);outline:none;font-size:12.5px;max-width:190px;box-shadow:none}.wl-select:focus{border-color:var(--wl-focus-border);box-shadow:var(--wl-focus-shadow)}.wl-collectionbar{display:flex;align-items:center;flex-wrap:wrap;gap:6px;margin-top:15px}.wl-facet-label{font-size:11px;color:var(--wl-sub);font-weight:650;letter-spacing:.07em;margin-right:4px}.wl-tab{border:1px solid transparent;border-radius:999px;background:transparent;color:var(--wl-sub);padding:6px 12px;font-size:12.5px;line-height:1.3;font-weight:600}.wl-tab:hover{background:var(--wl-card2);color:var(--wl-text)}.wl-tab.active{color:var(--wl-accent);background:color-mix(in srgb,var(--wl-accent) 10%,var(--wl-card));border-color:color-mix(in srgb,var(--wl-accent) 23%,var(--wl-card))}.wl-count{font-size:11px;opacity:.68;margin-left:4px;font-variant-numeric:tabular-nums}
.wl-filters{display:flex;flex-direction:column;gap:10px;margin-top:13px;padding-top:13px;border-top:1px dashed var(--wl-line)}.wl-filterline{display:flex;align-items:center;gap:7px;flex-wrap:wrap}.wl-chip{border:1px solid var(--wl-line);border-radius:9px;background:transparent;color:var(--wl-sub);padding:5px 10px;font-size:11.5px;line-height:1.35;font-weight:550}.wl-chip:hover{color:var(--wl-text);border-color:color-mix(in srgb,var(--wl-accent) 30%,var(--wl-line))}.wl-chip.active{color:var(--wl-accent);background:color-mix(in srgb,var(--wl-accent) 8%,transparent);border-color:color-mix(in srgb,var(--wl-accent) 30%,var(--wl-line));font-weight:650}.wl-toolbar{display:flex;align-items:center;justify-content:space-between;gap:15px;flex-wrap:wrap;padding:9px 8px 5px}.wl-result-summary{font-size:12.5px;color:var(--wl-sub);line-height:1.4}.wl-result-summary strong{color:var(--wl-text);font-weight:680}.wl-clearbtn{border:0;background:transparent;color:var(--wl-accent);font-size:12px;padding:5px 8px}.wl-clearbtn:hover{text-decoration:underline}
.wl-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,350px),1fr));gap:15px;margin-top:10px}.wl-card{display:flex;flex-direction:column;min-height:222px;border:1px solid var(--wl-line);border-radius:19px;padding:19px 20px 16px;background:var(--wl-card);cursor:pointer;outline:none;transition:transform .18s ease,border-color .18s ease,box-shadow .18s ease;position:relative;overflow:hidden}.wl-card:hover,.wl-card:focus-visible{transform:translateY(-3px);border-color:color-mix(in srgb,var(--wl-accent) 40%,var(--wl-line));box-shadow:0 17px 32px rgba(39,52,106,.11)}.wl-card:focus-visible{box-shadow:0 0 0 3px color-mix(in srgb,var(--wl-accent) 25%,transparent),0 17px 32px rgba(39,52,106,.11)}
  .wl-card-top{display:flex;align-items:center;justify-content:space-between;gap:9px;margin-bottom:10px}.wl-badge{display:inline-flex;align-items:center;max-width:100%;border-radius:7px;padding:4px 7px;font-size:10.5px;line-height:1.2;font-weight:650;color:var(--wl-accent);background:color-mix(in srgb,var(--wl-accent) 9%,transparent);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.wl-badge.neutral{color:var(--wl-sub);background:var(--wl-card2)}.wl-badge-btn{appearance:none;border:0;font-family:inherit;cursor:pointer}.wl-badge-btn:focus-visible{outline:2px solid var(--wl-accent);outline-offset:2px}.wl-card .wl-badge{font-size:11.5px;line-height:1.2;font-weight:650}.wl-card h3{font-size:16px;line-height:1.52;letter-spacing:-.011em;font-weight:700;margin:0 0 8px;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}.wl-tags{display:flex;flex-wrap:wrap;gap:5px;margin:0 0 9px}.wl-tag{display:inline-block;max-width:100%;padding:2px 6px;border-radius:5px;background:var(--wl-card2);color:var(--wl-muted);font-size:10px;line-height:1.45;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.wl-abstract{font-size:12.5px;line-height:1.76;color:var(--wl-sub);margin:0;white-space:pre-wrap;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;flex:1}.wl-card-foot{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:14px;padding-top:11px;border-top:1px solid color-mix(in srgb,var(--wl-line) 70%,transparent);font-size:10.8px;color:var(--wl-sub)}.wl-card-meta{display:flex;align-items:center;gap:7px;white-space:nowrap;overflow:hidden}.wl-sep{opacity:.35}.wl-arrow{appearance:none;border:0;padding:0;font:inherit;display:inline-flex;width:28px;height:28px;align-items:center;justify-content:center;border-radius:50%;background:var(--wl-card2);color:var(--wl-sub);transition:all .18s;flex:none;cursor:pointer}.wl-arrow:hover,.wl-arrow:focus-visible{color:var(--wl-accent);background:color-mix(in srgb,var(--wl-accent) 18%,var(--wl-card))}.wl-arrow:focus-visible{outline:2px solid var(--wl-accent);outline-offset:2px}.wl-arrow:disabled{opacity:.55;cursor:default}.wl-card:hover .wl-arrow{background:color-mix(in srgb,var(--wl-accent) 18%,var(--wl-card));color:var(--wl-accent);transform:translateX(1px)}
.wl-empty{border:1px dashed var(--wl-line);border-radius:22px;padding:57px 20px;text-align:center;margin-top:13px;color:var(--wl-sub)}.wl-empty strong{display:block;color:var(--wl-text);font-size:17px;margin-bottom:6px}.wl-empty p{font-size:13px;margin:0 0 17px}.wl-sentinel{display:flex;justify-content:center;margin-top:24px}.wl-loadmore{padding:9px 25px;border-radius:999px}.wl-status-page{display:flex;align-items:center;justify-content:center;flex-direction:column;gap:12px;min-height:65vh;color:var(--wl-sub);font-size:13px}.wl-errorbox{max-width:540px;border:1px solid rgba(224,75,90,.28);background:var(--wl-card);border-radius:20px;padding:28px 30px;margin:60px auto;text-align:center;color:var(--wl-sub)}.wl-errorbox h2{font-size:20px;color:var(--wl-text);margin:0 0 8px}.wl-errorbox p{margin:0 0 16px;line-height:1.7}
.wl-skeleton{height:222px;border-radius:19px;border:1px solid var(--wl-line);background:linear-gradient(100deg,var(--wl-card) 30%,var(--wl-card2) 48%,var(--wl-card) 67%);background-size:300% 100%;animation:wlShimmer 1.5s infinite}@keyframes wlShimmer{from{background-position:100% 0}to{background-position:-100% 0}}
.wl-overlay{position:fixed;inset:0;z-index:30000;display:flex;align-items:flex-start;justify-content:center;padding:40px 20px;background:rgba(12,19,39,.58);backdrop-filter:blur(7px);overflow:auto;animation:wlFade .16s ease}@keyframes wlFade{from{opacity:0}to{opacity:1}}.wl-modal{width:min(940px,100%);max-height:calc(100vh - 80px);display:flex;flex-direction:column;border:1px solid color-mix(in srgb,var(--wl-line) 90%,#fff 10%);border-radius:24px;background:var(--wl-card);box-shadow:0 35px 100px rgba(3,10,32,.28);overflow:hidden;animation:wlRise .2s ease}@keyframes wlRise{from{opacity:.6;transform:translateY(9px) scale(.99)}to{opacity:1;transform:none}}
.wl-modal-head{position:relative;padding:26px 29px 21px;border-bottom:1px solid var(--wl-line);background:linear-gradient(120deg,color-mix(in srgb,var(--wl-accent) 9%,var(--wl-card)),var(--wl-card) 62%)}.wl-modal-badges{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px}.wl-modal h2{font-size:23px;line-height:1.42;letter-spacing:-.022em;margin:0;padding-right:42px;overflow-wrap:anywhere}.wl-close{position:absolute;right:20px;top:20px;width:33px;height:33px;border-radius:50%;border:1px solid var(--wl-line);display:flex;align-items:center;justify-content:center;background:var(--wl-card);color:var(--wl-sub);font-size:20px;line-height:1}.wl-close:hover{color:var(--wl-text);border-color:var(--wl-accent)}
.wl-modal-body{padding:21px 29px 25px;overflow-y:auto;overscroll-behavior:contain}.wl-callout{border:1px solid color-mix(in srgb,var(--wl-accent) 18%,var(--wl-line));border-radius:15px;padding:14px 16px;background:color-mix(in srgb,var(--wl-accent) 4%,var(--wl-card))}.wl-callout-title{font-size:11px;font-weight:700;color:var(--wl-accent);letter-spacing:.05em;margin-bottom:5px}.wl-callout p{margin:0;font-size:13.5px;line-height:1.82;color:var(--wl-text);white-space:pre-wrap;overflow-wrap:anywhere}.wl-callout.tone2{border-color:var(--wl-line);background:var(--wl-card2)}.wl-callout.tone2 .wl-callout-title{color:var(--wl-sub)}
.wl-detail-section{margin-top:20px}.wl-section-title{font-size:11.5px;letter-spacing:.08em;color:var(--wl-sub);font-weight:700;margin:0 0 9px}.wl-meta-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}.wl-meta-item{border:1px solid var(--wl-line);border-radius:11px;padding:9px 11px;min-width:0}.wl-meta-label{display:block;font-size:10px;color:var(--wl-sub);margin-bottom:2px}.wl-meta-value{display:block;font-size:12px;font-weight:600;overflow-wrap:anywhere}.wl-path{border:1px solid var(--wl-line);border-radius:11px;padding:10px 12px;background:var(--wl-card2);font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11.5px;line-height:1.6;overflow-wrap:anywhere;color:var(--wl-sub)}
.wl-excerpt{border:1px solid var(--wl-line);border-radius:14px;background:var(--wl-card2);padding:16px 18px;margin:0;max-height:400px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;font:13px/1.85 ui-sans-serif,system-ui,"PingFang SC","Microsoft YaHei",sans-serif;color:var(--wl-text)}.wl-excerpt-note{font-size:11px;color:var(--wl-sub);margin:8px 0 0}.wl-modal-foot{display:flex;align-items:center;justify-content:space-between;gap:13px;flex-wrap:wrap;padding:16px 29px;border-top:1px solid var(--wl-line);background:var(--wl-card2)}.wl-foot-hint{font-size:11px;color:var(--wl-sub);line-height:1.55}.wl-foot-actions{display:flex;gap:8px}.wl-msg{border-radius:10px;padding:8px 11px;font-size:12px;line-height:1.55;margin-bottom:12px;overflow-wrap:anywhere}.wl-msg.ok{background:rgba(22,163,106,.09);color:var(--wl-success);border:1px solid rgba(22,163,106,.22)}.wl-msg.err{background:rgba(224,75,90,.08);color:var(--wl-danger-strong);border:1px solid rgba(224,75,90,.22)}
.wl-footer{margin-top:29px;text-align:center;color:var(--wl-sub);font-size:11px;letter-spacing:.015em;opacity:.78}.wl-toast{pointer-events:none;position:fixed;left:50%;bottom:25px;transform:translateX(-50%);z-index:40000;padding:9px 18px;border-radius:999px;background:#172033;color:#fff;font-size:12px;box-shadow:0 8px 30px rgba(0,0,0,.25)}
@media(max-width:1080px){.wl-hero-actions{grid-template-columns:repeat(2,minmax(124px,1fr))}}
@media(max-width:880px){.wl-shell{padding:20px 18px 55px}.wl-hero{padding:26px 22px 23px;border-radius:22px}.wl-title-row{align-items:flex-start;flex-direction:column;gap:15px}.wl-hero-actions{width:100%;grid-template-columns:repeat(2,minmax(0,1fr))}.wl-stats{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.wl-stat{padding:15px}.wl-searchrow{flex-wrap:wrap}.wl-searchbox{flex-basis:100%}.wl-select{flex:1;max-width:none;min-width:105px}.wl-modal-head,.wl-modal-body{padding-left:20px;padding-right:20px}.wl-modal-foot{padding-left:20px;padding-right:20px}.wl-meta-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.wl-overlay{padding:14px}.wl-modal{max-height:calc(100vh - 28px);border-radius:19px}.wl-card{min-height:205px}}
 @media(max-width:470px){.wl-stats{gap:8px}.wl-stat-value{font-size:24px}.wl-result-summary{font-size:11.5px}}
 @media(prefers-reduced-motion:reduce){.wl-root *{animation-duration:.01ms!important;transition-duration:.01ms!important;scroll-behavior:auto!important}}
.wl-btn.danger{border-color:color-mix(in srgb,var(--wl-danger) 42%,var(--wl-line));color:var(--wl-danger);background:color-mix(in srgb,var(--wl-danger) 7%,transparent)}.wl-btn.danger:hover{border-color:var(--wl-danger);background:color-mix(in srgb,var(--wl-danger) 12%,transparent)}.wl-btn.danger-solid{border-color:var(--wl-danger);color:#fff;background:var(--wl-danger)}.wl-btn.danger-solid:hover{border-color:var(--wl-danger-strong);background:var(--wl-danger-strong)}
.wl-manage-panel{margin-top:20px;padding:17px 18px;border:1px solid var(--wl-line);border-radius:15px;background:var(--wl-card2)}.wl-manage-panel h3{margin:0 0 5px;font-size:13px;color:var(--wl-text)}.wl-manage-note{margin:0 0 16px;font-size:12px;color:var(--wl-sub);line-height:1.75}.wl-manage-row{display:flex;align-items:center;gap:9px;flex-wrap:wrap;margin-top:11px}.wl-manage-row label{font-size:12px;color:var(--wl-sub);font-weight:600}.wl-manage-row .wl-select{height:36px;flex:1;min-width:130px}.wl-manage-danger{padding-top:15px;margin-top:16px;border-top:1px dashed var(--wl-line)}.wl-manage-warning{margin:10px 0 0;padding:10px 12px;border-radius:10px;border:1px solid color-mix(in srgb,var(--wl-danger) 30%,var(--wl-line));background:color-mix(in srgb,var(--wl-danger) 7%,transparent);color:var(--wl-danger-strong);font-size:12px;line-height:1.65}.wl-manage-panel .wl-msg{margin:12px 0 0}
.wl-modal-foot .wl-btn{height:36px;min-height:36px;padding:0 14px;border-radius:12px;font-size:13px;line-height:1.25}.wl-modal-foot .wl-foot-manage{display:flex;align-items:center;gap:8px;flex:1 1 auto;min-width:0;flex-wrap:nowrap}.wl-foot-manage .wl-manage-trigger{gap:6px;height:36px;min-height:36px;padding:0 14px;border-radius:12px;font-size:13px;line-height:1.25;flex:none}.wl-manage-trigger .wl-manage-caret{flex:none;transition:transform .18s ease}.wl-manage-trigger[aria-expanded="false"] .wl-manage-caret{transform:rotate(0deg)}.wl-manage-trigger[aria-expanded="true"] .wl-manage-caret{transform:rotate(180deg)}.wl-manage-inline{display:flex;align-items:center;gap:8px;flex:1 1 320px;min-width:0;flex-wrap:wrap}.wl-manage-inline .wl-select{height:36px;flex:1 1 150px;min-width:120px;max-width:230px;border-radius:12px;font-size:13px}.wl-manage-inline .wl-btn{height:36px;min-height:36px;padding:0 14px;border-radius:12px;font-size:13px;line-height:1.25;flex:none}.wl-manage-inline .wl-btn.primary{box-shadow:0 3px 9px rgba(59,80,215,.18)}.wl-manage-confirm{display:flex;align-items:center;gap:8px;flex:1 1 100%;min-width:0;flex-wrap:wrap}.wl-manage-inline-warning{margin:0;flex:1 1 240px;min-width:0;font-size:11.5px;line-height:1.55;color:var(--wl-danger-strong);overflow-wrap:anywhere}.wl-manage-confirm-actions{display:flex;align-items:center;gap:6px;flex:none}.wl-manage-inline .wl-manage-inline-error{flex:1 1 100%;margin:0;padding:7px 10px;border-radius:9px;font-size:11.5px;line-height:1.5}@media(max-width:640px){.wl-modal-foot .wl-foot-manage{flex-wrap:wrap}.wl-foot-manage .wl-manage-inline{flex-basis:100%}}@media(max-width:880px){.wl-modal-foot .wl-foot-manage{flex-basis:100%}.wl-foot-actions{margin-left:auto}}
.wl-import{width:min(740px,100%)}.wl-import .wl-modal-body{padding-top:19px;padding-bottom:23px}.wl-import-intro{margin:0 0 16px;color:var(--wl-sub);font-size:12.5px;line-height:1.75}.wl-import-section{margin-top:17px}.wl-import-label{display:block;margin:0 0 7px;font-size:12px;color:var(--wl-text);font-weight:650}.wl-mode-row{display:flex;gap:9px;flex-wrap:wrap}.wl-mode-btn{flex:1;min-width:170px;text-align:left;border:1px solid var(--wl-line);border-radius:12px;padding:11px 13px;background:var(--wl-card);color:var(--wl-text);font-size:12.5px;font-weight:650}.wl-mode-btn small{display:block;margin-top:3px;font-size:10.5px;font-weight:400;color:var(--wl-sub);line-height:1.5}.wl-mode-btn.active{border-color:color-mix(in srgb,var(--wl-accent) 50%,var(--wl-line));background:color-mix(in srgb,var(--wl-accent) 7%,var(--wl-card))}.wl-import-pickrow{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:10px}.wl-import-count{font-size:11.5px;color:var(--wl-sub)}.wl-pick-list{max-height:135px;overflow:auto;border:1px solid var(--wl-line);border-radius:11px;background:var(--wl-card2);padding:8px 11px;margin-top:9px;font:11.5px/1.7 ui-monospace,SFMono-Regular,Consolas,monospace;color:var(--wl-sub);overflow-wrap:anywhere}.wl-import-grid{display:grid;grid-template-columns:minmax(170px,1fr);gap:5px;margin-top:7px}.wl-import-collection{height:40px;max-width:none;width:100%}.wl-import-input{width:100%;box-sizing:border-box;height:40px;border:1px solid var(--wl-line);border-radius:11px;padding:0 12px;background:var(--wl-card);color:var(--wl-text);outline:none}.wl-import-input:focus{border-color:var(--wl-accent)}.wl-import-actions{display:flex;justify-content:flex-end;gap:9px;margin-top:20px;flex-wrap:wrap}.wl-import-progress{margin-top:15px;padding:12px 14px;border:1px solid var(--wl-line);border-radius:12px;background:var(--wl-card2);font-size:12.5px;line-height:1.7;color:var(--wl-text)}.wl-import-progress .wl-spin{margin-right:7px;vertical-align:-2px}.wl-import-totals{display:flex;flex-wrap:wrap;gap:6px 13px;margin:8px 0 0;color:var(--wl-sub);font-size:11.5px}.wl-import-totals strong{color:var(--wl-text)}
.wl-quality{width:min(980px,100%)}.wl-quality-count{display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:18px;padding:0 5px;border-radius:999px;background:var(--wl-danger);color:#fff;font-size:10px;font-weight:700;line-height:1}.wl-quality-intro{margin:0 0 13px;color:var(--wl-sub);font-size:12.5px;line-height:1.75}.wl-quality-grid{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:8px;margin:11px 0 14px}.wl-quality-tile{border:1px solid var(--wl-line);border-radius:12px;padding:9px 11px;background:var(--wl-card2);min-width:0}.wl-quality-tile b{display:block;font-size:19px;line-height:1.3;color:var(--wl-text);font-variant-numeric:tabular-nums}.wl-quality-tile span{font-size:10.5px;color:var(--wl-sub);line-height:1.4}.wl-quality-section{margin-top:17px}.wl-quality-section h3{margin:0 0 8px;font-size:12.5px;color:var(--wl-text);letter-spacing:.01em}.wl-quality-pending-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:0 0 8px;flex-wrap:wrap}.wl-quality-pending-head h3{margin:0}.wl-quality-checks,.wl-quality-groups,.wl-quality-pending,.wl-quality-changes{display:flex;flex-direction:column;gap:6px}.wl-quality-row{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;border:1px solid var(--wl-line);border-radius:10px;padding:8px 10px;background:var(--wl-card);font-size:12px;line-height:1.55;min-width:0}.wl-quality-row .wl-quality-name{font-weight:650;color:var(--wl-text);overflow-wrap:anywhere}.wl-quality-row .wl-quality-hint{display:block;margin-top:2px;color:var(--wl-sub);font-size:11px;font-weight:400;line-height:1.55}.wl-quality-num{flex:none;color:var(--wl-sub);font-size:11.5px;font-variant-numeric:tabular-nums;white-space:nowrap}.wl-quality-num.ok{color:var(--wl-success)}.wl-quality-num.bad{color:var(--wl-danger-strong);font-weight:700}.wl-quality-rule{display:flex;align-items:flex-start;gap:8px;padding:6px 0;border-bottom:1px dashed var(--wl-line);font-size:12px;line-height:1.6;cursor:pointer}.wl-quality-rule:last-child{border-bottom:0}.wl-quality-rule input{margin-top:4px;flex:none;accent-color:var(--wl-accent)}.wl-quality-rule span{color:var(--wl-sub);font-size:11px;display:block;margin-top:1px;line-height:1.55}.wl-quality-rule strong{color:var(--wl-text);font-weight:650}.wl-quality-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:12px}.wl-quality-pending-row{border:1px solid rgba(209,69,89,.27);border-radius:11px;padding:10px 12px;background:rgba(209,69,89,.045);font-size:12px;line-height:1.6}.wl-quality-pending-row strong{display:block;color:var(--wl-text);overflow-wrap:anywhere}.wl-quality-pending-row small{display:block;color:var(--wl-sub);font-size:11px;overflow-wrap:anywhere;margin-top:2px}.wl-quality-pending-actions{display:flex;gap:7px;flex-wrap:wrap;margin-top:8px}.wl-quality-pending-actions .wl-btn{padding:6px 10px;font-size:11.5px;border-radius:9px}.wl-quality-diff{font:11px/1.65 ui-monospace,SFMono-Regular,Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere;border:1px solid var(--wl-line);border-radius:9px;padding:7px 9px;margin-top:7px;background:var(--wl-card2);color:var(--wl-sub);max-height:150px;overflow:auto}.wl-quality-empty{font-size:12px;color:var(--wl-sub);padding:5px 0}.wl-quality-foot-note{font-size:11px;color:var(--wl-sub);line-height:1.6}
.wl-import-quality{margin-top:9px;border:1px solid var(--wl-line);border-radius:11px;padding:9px 11px;background:var(--wl-card2);font-size:11.5px;line-height:1.6;min-width:0}.wl-import-quality.review{border-color:rgba(209,69,89,.3);background:rgba(209,69,89,.045)}.wl-import-quality-head{display:flex;justify-content:space-between;gap:4px 10px;flex-wrap:wrap;align-items:baseline}.wl-import-quality-head strong{color:var(--wl-text);font-size:12px}.wl-import-quality-head span{color:var(--wl-sub);font-size:10.5px}.wl-import-quality-note{margin-top:4px;color:var(--wl-sub);font-size:11px;line-height:1.55}.wl-import-quality .wl-task-actions{margin-top:7px}.wl-import-risk-list{list-style:none;margin:6px 0 0;padding:0;display:flex;flex-direction:column;gap:5px}.wl-import-risk-list li{padding:6px 8px;border:1px solid var(--wl-line);border-radius:8px;background:var(--wl-card);display:flex;flex-direction:column;gap:1px;min-width:0}.wl-import-risk-list strong{font-size:11.5px;color:var(--wl-text);overflow-wrap:anywhere}.wl-import-risk-reasons{font-size:10.5px;color:var(--wl-danger-strong);overflow-wrap:anywhere}.wl-import-risk-list small{font-size:10px;color:var(--wl-sub);overflow-wrap:anywhere}.wl-quality-row-toggle{width:100%;text-align:left;font:inherit;color:inherit;cursor:pointer;align-items:center}.wl-quality-row-toggle:hover{border-color:color-mix(in srgb,var(--wl-accent) 28%,var(--wl-line));background:var(--wl-card2)}.wl-quality-chevron{display:block;margin-top:3px;text-align:right;font-size:10.5px;color:var(--wl-accent);font-weight:600}.wl-risk-detail{margin-top:-2px;border:1px solid var(--wl-line);border-radius:10px;padding:10px 12px;background:var(--wl-card2);min-width:0;font-size:11.5px;line-height:1.6}.wl-risk-detail-head{display:flex;flex-wrap:wrap;gap:3px 10px;align-items:baseline;color:var(--wl-sub);font-size:11px}.wl-risk-detail-head strong{font-size:12px;color:var(--wl-text)}.wl-risk-doc-list{display:flex;flex-direction:column;gap:7px;margin-top:8px;max-height:320px;overflow:auto}.wl-risk-doc{border:1px solid var(--wl-line);border-radius:9px;padding:7px 9px;background:var(--wl-card);min-width:0}.wl-risk-doc-head{display:flex;align-items:flex-start;justify-content:space-between;gap:4px 8px;flex-wrap:wrap}.wl-risk-doc-head strong{font-size:11.5px;color:var(--wl-text);overflow-wrap:anywhere}.wl-risk-count{flex:none;font-size:10.5px;color:var(--wl-danger-strong);font-weight:600;overflow-wrap:anywhere}.wl-risk-doc small{display:block;font-size:10px;color:var(--wl-sub);overflow-wrap:anywhere;margin-top:1px}.wl-risk-samples{margin-top:4px;display:flex;flex-direction:column;gap:2px}.wl-sample{font:10.5px/1.55 ui-monospace,SFMono-Regular,Consolas,monospace;color:var(--wl-sub);background:var(--wl-card2);border-radius:6px;padding:3px 6px;overflow-wrap:anywhere}.wl-pending-detail{margin-top:9px;border-top:1px dashed var(--wl-line);padding-top:9px;font-size:11.5px;line-height:1.6;color:var(--wl-text);min-width:0}.wl-pending-detail-meta{font-size:10.5px;color:var(--wl-sub);overflow-wrap:anywhere;margin-bottom:4px}.wl-quality-issues{margin:5px 0 0;padding-left:17px;display:flex;flex-direction:column;gap:4px}.wl-quality-issues strong{font-size:11.5px;color:var(--wl-text)}.wl-quality-issues span{color:var(--wl-sub);font-size:10.5px}.wl-sample-groups{margin-top:6px;display:flex;flex-direction:column;gap:5px}.wl-sample-group strong{display:block;font-size:10.5px;color:var(--wl-text);margin-bottom:2px}
`;

    const LIST_CSS = `
.wl-toolbar-right{display:flex;align-items:center;gap:9px;flex-wrap:wrap}
.wl-layoutswitcher{display:inline-flex;align-items:center;gap:2px;padding:3px;border:1px solid var(--wl-line);border-radius:11px;background:var(--wl-card2)}
.wl-layoutbtn{display:inline-flex;align-items:center;justify-content:center;gap:5px;border:1px solid transparent;border-radius:8px;background:transparent;color:var(--wl-sub);padding:5px 9px;font-size:11.5px;line-height:1.35;font-weight:600;transition:background .15s,color .15s,border-color .15s}
.wl-layoutbtn:hover{color:var(--wl-text)}.wl-layoutbtn.active{color:var(--wl-accent);background:var(--wl-card);border-color:color-mix(in srgb,var(--wl-accent) 23%,var(--wl-line));box-shadow:0 2px 6px rgba(30,45,90,.07)}
.wl-layoutbtn:focus-visible{outline:2px solid var(--wl-accent);outline-offset:1px}.wl-layoutbtn[disabled]{opacity:.55;cursor:wait}
.wl-list{display:flex;flex-direction:column;gap:8px;margin-top:10px}
.wl-list.wl-list-minimal{gap:6px}
.wl-row{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:20px;min-height:92px;border:1px solid var(--wl-line);border-radius:15px;padding:12px 16px;background:var(--wl-card);cursor:pointer;outline:none;transition:border-color .16s,box-shadow .16s,background .16s}
.wl-row:hover,.wl-row:focus-visible{border-color:color-mix(in srgb,var(--wl-accent) 40%,var(--wl-line));background:color-mix(in srgb,var(--wl-accent) 4%,var(--wl-card));box-shadow:0 8px 22px rgba(39,52,106,.08)}.wl-row:focus-visible{box-shadow:0 0 0 3px color-mix(in srgb,var(--wl-accent) 25%,transparent),0 8px 22px rgba(39,52,106,.08)}
.wl-row-main{min-width:0}.wl-row-top{display:flex;align-items:center;flex-wrap:wrap;gap:5px;margin-bottom:5px}
.wl-row .wl-badge{font-size:11.5px;line-height:1.25;padding:3px 7px}.wl-row-tags{display:inline-flex;align-items:center;flex-wrap:wrap;gap:4px;margin-left:5px}.wl-row-tags .wl-tag{font-size:10px;padding:2px 6px}
.wl-row-title{font-size:15.5px;line-height:1.45;letter-spacing:-.009em;font-weight:680;margin:0 0 3px;overflow-wrap:anywhere;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer}
.wl-row-abstract{font-size:12px;line-height:1.62;color:var(--wl-sub);margin:0;overflow-wrap:anywhere;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.wl-row-side{display:flex;align-items:center;gap:14px;flex:none;padding-left:6px}.wl-row-meta{display:flex;align-items:center;gap:7px;flex-wrap:wrap;justify-content:flex-end;font-size:11px;color:var(--wl-sub);line-height:1.55;white-space:nowrap}.wl-row:hover .wl-arrow,.wl-row:focus-visible .wl-arrow{color:var(--wl-accent);background:color-mix(in srgb,var(--wl-accent) 12%,var(--wl-card))}
.wl-row.wl-row-minimal{grid-template-columns:minmax(0,1fr) auto;gap:12px;min-height:44px;padding:7px 12px 7px 16px;border-radius:12px;align-items:center}
.wl-row.wl-row-minimal .wl-row-title{margin:0;font-size:15px;line-height:1.45;display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.wl-row.wl-row-minimal .wl-row-side{justify-content:flex-end;padding-left:0;gap:0}
@media(max-width:760px){.wl-row{grid-template-columns:minmax(0,1fr);gap:8px;padding:12px 14px}.wl-row-side{justify-content:space-between;padding-left:0}.wl-row-meta{justify-content:flex-start}.wl-row-title{white-space:normal;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}.wl-row-abstract{white-space:normal;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}}
@media(max-width:470px){.wl-layoutbtn span{display:none}.wl-layoutbtn{padding:6px 8px}}
@media(prefers-reduced-motion:reduce){.wl-row,.wl-layoutbtn{transition:none}}
`;

    const SEARCH_CSS = `
.wl-searchmodes{display:inline-flex;align-items:center;gap:3px;height:48px;padding:3px;border:1px solid var(--wl-line);border-radius:12px;background:var(--wl-card);flex:none}
.wl-searchmode{height:40px;border:1px solid transparent;border-radius:9px;background:transparent;color:var(--wl-sub);padding:0 11px;font-size:12px;line-height:1.35;font-weight:600;white-space:nowrap;transition:background .15s,color .15s,border-color .15s}
.wl-searchmode:hover{border-color:var(--wl-line);color:var(--wl-text)}.wl-searchmode.active{border-color:color-mix(in srgb,var(--wl-accent) 25%,var(--wl-line));background:var(--wl-card2);color:var(--wl-accent);box-shadow:0 2px 6px rgba(30,45,90,.07)}.wl-searchmode:focus-visible{outline:2px solid var(--wl-accent);outline-offset:2px}
.wl-searchrow .wl-select{height:48px;border-radius:12px;background:var(--wl-card)}
.wl-searchbtn{height:48px;min-width:86px;flex:none;border-radius:12px;padding-left:15px;padding-right:15px}.wl-searchbtn .wl-spin{width:14px;height:14px}
.wl-searchwarning{display:flex;align-items:flex-start;gap:8px;margin:10px 3px 0;padding:10px 13px;border:1px solid rgba(218,158,53,.34);border-radius:11px;background:rgba(218,158,53,.08);color:var(--wl-sub);font-size:12px;line-height:1.7;overflow-wrap:anywhere}.wl-searchwarning strong{color:var(--wl-warning);font-weight:700;white-space:nowrap}
.wl-searchwait{display:flex;align-items:flex-start;gap:12px;margin-top:12px;padding:24px 22px;border:1px solid var(--wl-line);border-radius:16px;background:var(--wl-card);color:var(--wl-sub)}.wl-searchwait strong{display:block;margin-bottom:4px;color:var(--wl-text);font-size:14px}.wl-searchwait p{margin:0;font-size:12.5px;line-height:1.75}.wl-searchwait>.wl-spin{flex:none;margin-top:4px;color:var(--wl-accent)}
.wl-searchfail{border-color:rgba(224,75,90,.33);background:rgba(224,75,90,.055)}.wl-searchfail strong{color:#d14559}.wl-searchfail p{flex:1;overflow-wrap:anywhere}.wl-searchfail .wl-btn{flex:none}
.wl-searchhint{background:color-mix(in srgb,var(--wl-accent) 4%,var(--wl-card))}.wl-searchhint>svg{flex:none;color:var(--wl-accent)}
.wl-search-empty{padding:48px 20px}.wl-search-empty p{margin-bottom:0}.wl-search-empty .wl-btn{margin-top:15px}
.wl-version{display:inline-flex;align-items:center;flex:none;border:1px solid color-mix(in srgb,var(--wl-accent) 30%,var(--wl-line));border-radius:999px;padding:2px 7px;background:color-mix(in srgb,var(--wl-card) 72%,transparent);color:var(--wl-accent);font-size:10px;line-height:1.3;font-weight:700;letter-spacing:.03em;text-transform:none;font-variant-numeric:tabular-nums;white-space:nowrap}
.wl-term-hit{background:color-mix(in srgb,var(--wl-accent) 25%,transparent);color:inherit;padding:1px 2px;margin:0 -1px;border-radius:4px;box-shadow:inset 0 -1.5px 0 color-mix(in srgb,var(--wl-accent) 62%,transparent);font-weight:inherit}
.wl-matchkind{display:inline-flex;align-items:center;flex:none;border:1px solid transparent;border-radius:999px;padding:2px 7px;font-size:10px;line-height:1.35;font-weight:650;white-space:nowrap;cursor:help}
.wl-matchkind-lexical{color:var(--wl-accent);border-color:color-mix(in srgb,var(--wl-accent) 25%,var(--wl-line));background:color-mix(in srgb,var(--wl-accent) 8%,transparent)}
.wl-matchkind-semantic{color:var(--wl-sub);border-color:var(--wl-line);border-style:dashed;background:transparent}
.wl-card-badges{display:flex;align-items:center;gap:7px;min-width:0;overflow:hidden}
.wl-evidence-caveat{margin:8px 0 0;padding:7px 9px;border-left:2px solid color-mix(in srgb,var(--wl-accent) 45%,var(--wl-line));border-radius:0 6px 6px 0;background:color-mix(in srgb,var(--wl-accent) 4%,transparent);font-size:11px;line-height:1.6;color:var(--wl-sub)}
@media(max-width:1080px){.wl-searchrow{flex-wrap:wrap}.wl-searchbox{flex-basis:100%}}
@media(max-width:470px){.wl-searchmodes{width:100%}.wl-searchmode{flex:1}.wl-searchbtn{flex:1}.wl-searchwarning{flex-direction:column;gap:2px}}
@media(prefers-reduced-motion:reduce){.wl-searchmode{transition:none}}
`;

    const TASK_CSS = `
.wl-taskdock{position:fixed;right:24px;bottom:22px;z-index:28000;display:flex;flex-direction:column;align-items:flex-end;gap:9px;width:min(408px,calc(100vw - 28px));max-height:calc(100vh - 24px);pointer-events:none;font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
.wl-taskstack{position:fixed;right:24px;bottom:22px;z-index:28000;display:flex;flex-direction:column;align-items:flex-end;gap:9px;width:min(408px,calc(100vw - 28px));max-height:calc(100vh - 24px);pointer-events:none}
.wl-taskstack .wl-taskdock{position:static;right:auto;bottom:auto;z-index:auto;width:100%;max-height:none}
.wl-taskstack .wl-taskdock.expanded{width:100%}
.wl-taskdock.collapsed{width:auto;max-width:min(408px,calc(100vw - 28px))}
.wl-taskpill{flex:none;pointer-events:auto;max-width:100%;display:inline-flex;align-items:center;gap:9px;min-height:42px;border:1px solid var(--wl-line);border-radius:999px;padding:8px 13px;background:var(--wl-card);color:var(--wl-text);font-size:12.5px;font-weight:650;line-height:1.4;box-shadow:0 12px 34px rgba(12,22,48,.2);text-align:left;transition:transform .15s,border-color .15s,box-shadow .15s}
.wl-taskpill:hover{border-color:color-mix(in srgb,var(--wl-accent) 40%,var(--wl-line));transform:translateY(-1px);box-shadow:0 16px 38px rgba(12,22,48,.24)}
    .wl-taskpill.attention{border-color:rgba(218,158,53,.6)}
.wl-taskpill:active{transform:none}.wl-taskpill:focus-visible,.wl-task-x:focus-visible{outline:2px solid var(--wl-accent);outline-offset:2px}
.wl-task-pill-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wl-task-pill-chevron{flex:none;opacity:.55;transition:transform .18s ease}
.wl-taskpill .wl-spin{flex:none;color:var(--wl-accent)}
.wl-task-status-icon{width:22px;height:22px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;flex:none;background:color-mix(in srgb,var(--wl-accent) 10%,transparent);color:var(--wl-accent)}
.wl-task-status-icon.done{background:rgba(47,191,133,.12);color:#1c9b6c}.wl-task-status-icon.warning{background:rgba(218,158,53,.15);color:#c1861f}.wl-task-status-icon.error{background:rgba(224,75,90,.12);color:#cf4254}
.wl-taskpanel{pointer-events:auto;width:100%;max-height:calc(100vh - 84px);border:1px solid color-mix(in srgb,var(--wl-accent) 18%,var(--wl-line));border-radius:19px;background:var(--wl-card);box-shadow:0 22px 60px rgba(9,20,48,.28);overflow-x:hidden;overflow-y:auto;overscroll-behavior:contain;animation:wlTaskIn .2s ease;color:var(--wl-text)}
@keyframes wlTaskIn{from{opacity:0;transform:translateY(10px) scale(.985)}to{opacity:1;transform:none}}
.wl-task-head{display:flex;align-items:flex-start;gap:11px;padding:15px 15px 10px}.wl-task-head .wl-task-status-icon{width:31px;height:31px;margin-top:1px}
.wl-task-heading{flex:1;min-width:0}.wl-task-title{display:block;font-size:13.5px;font-weight:720;line-height:1.5;letter-spacing:-.005em;color:var(--wl-text)}
.wl-task-sub{margin-top:2px;font-size:11.5px;line-height:1.65;color:var(--wl-sub);overflow-wrap:anywhere}
.wl-task-x{appearance:none;flex:none;display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border:0;border-radius:8px;background:transparent;color:var(--wl-sub);margin:-2px -3px 0 0}
.wl-task-x:hover{background:var(--wl-card2);color:var(--wl-text)}.wl-task-x:disabled{opacity:.45;cursor:not-allowed}
.wl-taskbar{height:5px;border-radius:999px;background:color-mix(in srgb,var(--wl-line) 65%,transparent);margin:0 15px 12px;overflow:hidden}
.wl-taskbar>i{display:block;height:100%;border-radius:inherit;background:linear-gradient(90deg,var(--wl-primary),var(--wl-accent2));transition:width .35s ease}
.wl-taskbar.done>i{background:#2fbf85}.wl-taskbar.warning>i{background:linear-gradient(90deg,#e5a13a,#e28b33)}.wl-taskbar.error>i{background:#e05866}
.wl-taskbody{padding:0 15px 14px}.wl-taskbody .wl-import-totals{margin-top:8px}
.wl-task-current{font-size:12px;line-height:1.65;color:var(--wl-sub);margin-bottom:8px;overflow-wrap:anywhere}.wl-task-current strong{color:var(--wl-text);font-weight:650}
.wl-task-msg{margin-top:9px;padding:8px 10px;border:1px solid var(--wl-line);border-radius:9px;background:var(--wl-card2);color:var(--wl-sub);font-size:11.5px;line-height:1.65;overflow-wrap:anywhere}
.wl-task-msg.err{border-color:rgba(224,75,90,.3);background:rgba(224,75,90,.06);color:#c34253}.wl-task-msg.warn{border-color:rgba(218,158,53,.35);background:rgba(218,158,53,.08);color:#a66a16}
.wl-task-msg strong{display:block;margin-bottom:3px;font-weight:680}
.wl-task-actions{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:7px;margin-top:12px}.wl-task-actions .wl-btn{padding:7px 12px;font-size:12px;border-radius:10px}.wl-task-actions .wl-spin{width:12px;height:12px}
.wl-task-hint{flex:1;min-width:150px;font-size:10.5px;color:var(--wl-sub);opacity:.82;line-height:1.55}
@media(max-width:560px){.wl-taskdock{right:12px;bottom:12px;width:calc(100vw - 24px)}.wl-taskdock.collapsed{width:auto;max-width:calc(100vw - 24px)}.wl-taskstack{right:12px;bottom:12px;width:calc(100vw - 24px)}}
@media(prefers-reduced-motion:reduce){.wl-taskpanel{animation:none}.wl-taskbar>i{transition:none}.wl-task-pill-chevron{transition:none}}
.wl-mode-btn:disabled{opacity:.55;cursor:wait}
.wl-biblio{border:1px solid color-mix(in srgb,var(--wl-accent) 18%,var(--wl-line));border-radius:14px;padding:14px 15px;margin:0 0 16px;background:color-mix(in srgb,var(--wl-accent) 3%,var(--wl-card))}
.wl-biblio-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:5px}
.wl-biblio-title{font-size:13px;font-weight:720;color:var(--wl-text);margin:0}
.wl-biblio-note{font-size:11px;line-height:1.65;color:var(--wl-sub);margin:0 0 11px;overflow-wrap:anywhere}
.wl-biblio-grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:10px 12px}
.wl-biblio-field{display:flex;flex-direction:column;gap:4px;min-width:0}.wl-biblio-field.wide{grid-column:1/-1}
.wl-biblio-field label{font-size:11px;font-weight:650;color:var(--wl-sub)}
.wl-biblio-field input,.wl-biblio-field textarea{width:100%;box-sizing:border-box;border:1px solid var(--wl-line);border-radius:9px;background:var(--wl-card);color:var(--wl-text);padding:7px 9px;font:inherit;font-size:12px;line-height:1.55}
.wl-biblio-field textarea{min-height:58px;resize:vertical}
.wl-biblio-field input:focus,.wl-biblio-field textarea:focus{outline:2px solid color-mix(in srgb,var(--wl-accent) 45%,transparent);outline-offset:1px;border-color:var(--wl-accent)}
.wl-biblio-status{font-size:10.5px;line-height:1.55;color:var(--wl-sub);overflow-wrap:anywhere}
.wl-biblio-status.manual{color:#1c9b6c;font-weight:650}.wl-biblio-status.auto{color:var(--wl-accent)}
.wl-biblio-status.unresolved{color:#a66a16}
.wl-biblio-suggest{margin-top:3px;padding:6px 8px;border-radius:8px;background:var(--wl-card2);font-size:11px;line-height:1.6;overflow-wrap:anywhere}
.wl-biblio-suggest button{margin-left:5px;border:0;background:transparent;color:var(--wl-accent);font:inherit;font-weight:650;cursor:pointer;text-decoration:underline}
.wl-biblio-evidence{margin-top:4px;font-size:10.5px;line-height:1.55;color:var(--wl-sub);overflow-wrap:anywhere}
.wl-biblio-evidence summary{cursor:pointer;font-weight:600;color:var(--wl-sub)}
.wl-biblio-evidence ul{margin:4px 0 0;padding-left:17px}.wl-biblio-evidence li{margin:2px 0}
.wl-biblio-actions{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:7px;margin-top:12px}
.wl-biblio-actions .wl-btn{padding:7px 12px;font-size:12px;border-radius:10px}.wl-biblio-actions .wl-spin{width:12px;height:12px}
.wl-biblio-error{margin-top:8px}.wl-biblio-msg{margin-top:9px;font-size:11.5px;color:var(--wl-sub)}
.wl-doc-authors{margin:4px 0 0;font-size:11.5px;line-height:1.6;color:var(--wl-sub);overflow-wrap:anywhere}
.wl-row .wl-doc-authors,.wl-card .wl-doc-authors{margin:0 0 8px;font-size:11.8px;line-height:1.55}
.wl-doc-authors .wl-biblio-sep{opacity:.4;padding:0 5px}
.wl-doc-source{font-size:11px;line-height:1.55;color:var(--wl-sub);overflow-wrap:anywhere}
.wl-metabanner{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:0 0 12px;padding:8px 11px;border:1px solid color-mix(in srgb,var(--wl-accent) 20%,var(--wl-line));border-radius:10px;background:color-mix(in srgb,var(--wl-accent) 5%,var(--wl-card));font-size:11.5px;line-height:1.6;color:var(--wl-sub)}
.wl-metabanner .wl-spin{width:12px;height:12px}.wl-metabanner .wl-btn{padding:4px 9px;font-size:11px;border-radius:8px}
.wl-metabanner.err{border-color:rgba(224,75,90,.3);background:rgba(224,75,90,.06);color:#c34253}
@media(max-width:560px){.wl-biblio-grid{grid-template-columns:1fr}}
.wl-catmodal{width:min(860px,100%)}.wl-catmodal .wl-modal-head{padding-bottom:17px}.wl-catmodal .wl-modal-body{padding-top:17px}
.wl-cat-intro{margin:0 0 14px;font-size:12px;line-height:1.75;color:var(--wl-sub)}
.wl-cat-summary{display:flex;align-items:center;flex-wrap:wrap;gap:6px 13px;margin:0 0 13px;font-size:12px;color:var(--wl-sub)}
.wl-cat-summary strong{color:var(--wl-text);font-variant-numeric:tabular-nums}
.wl-cat-create{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:11px 12px;margin-bottom:13px;border:1px solid var(--wl-line);border-radius:12px;background:var(--wl-card2)}
.wl-cat-create label{flex:0 0 auto;font-size:12px;font-weight:650;color:var(--wl-text)}
.wl-cat-input{min-width:0;height:36px;border:1px solid var(--wl-line);border-radius:9px;background:var(--wl-card);color:var(--wl-text);padding:0 10px;font:inherit;font-size:12px;outline:none}
.wl-cat-input:focus{border-color:var(--wl-accent);box-shadow:0 0 0 2px color-mix(in srgb,var(--wl-accent) 18%,transparent)}
.wl-cat-create .wl-cat-input{flex:1 1 200px}.wl-cat-hint{flex-basis:100%;margin:0;font-size:10.5px;line-height:1.6;color:var(--wl-sub)}
.wl-cat-list{display:flex;flex-direction:column;gap:8px}
.wl-cat-row{border:1px solid var(--wl-line);border-radius:12px;padding:10px 12px;background:var(--wl-card)}
.wl-cat-row-main{display:flex;align-items:center;gap:9px;flex-wrap:wrap}
.wl-cat-name{font-size:13px;font-weight:660;color:var(--wl-text);overflow-wrap:anywhere;min-width:0;flex:1 1 190px}
.wl-cat-meta{font-size:11px;color:var(--wl-sub);white-space:nowrap;font-variant-numeric:tabular-nums}
.wl-cat-kind{border-radius:6px;padding:2px 6px;font-size:10px;line-height:1.45;background:var(--wl-card2);color:var(--wl-sub);border:0;font-weight:600;white-space:nowrap}
.wl-cat-kind.custom{color:var(--wl-accent);background:color-mix(in srgb,var(--wl-accent) 9%,transparent)}
.wl-cat-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-left:auto}
.wl-cat-actions .wl-btn{padding:5px 9px;font-size:11px;border-radius:8px}
.wl-cat-edit{display:flex;align-items:center;gap:7px;flex-wrap:wrap;margin-top:8px;padding-top:8px;border-top:1px dashed var(--wl-line)}
.wl-cat-edit .wl-cat-input{flex:1 1 220px}
.wl-cat-merge{margin-top:9px;padding:10px 11px;border:1px solid rgba(224,75,90,.25);border-radius:10px;background:rgba(224,75,90,.05)}
.wl-cat-merge p{margin:0 0 8px;font-size:11.5px;line-height:1.7;color:var(--wl-text);overflow-wrap:anywhere}
.wl-cat-merge-row{display:flex;align-items:center;gap:7px;flex-wrap:wrap}
.wl-cat-merge-row label{font-size:11.5px;color:var(--wl-sub);font-weight:600}
.wl-cat-merge-row .wl-select{height:36px;min-width:170px;flex:1 1 180px;max-width:none}
.wl-cat-merge .wl-btn{padding:6px 10px;font-size:11.5px;border-radius:9px}
.wl-cat-note{margin:11px 0 0;font-size:10.8px;line-height:1.65;color:var(--wl-sub)}
.wl-cat-empty{padding:18px 14px;border:1px dashed var(--wl-line);border-radius:12px;text-align:center;font-size:12px;color:var(--wl-sub)}
.wl-classify-panel{border:1px solid color-mix(in srgb,var(--wl-accent2) 24%,var(--wl-line));border-radius:14px;padding:14px 15px;margin:0 0 16px;background:color-mix(in srgb,var(--wl-accent2) 4%,var(--wl-card))}
.wl-classify-panel h3{margin:0 0 5px;font-size:13px;color:var(--wl-text)}
.wl-classify-panel .wl-manage-note{margin-bottom:9px}
.wl-classify-status{font-size:10.8px;line-height:1.6;color:var(--wl-sub)}
.wl-classify-status.manual{color:#1c9b6c;font-weight:650}
.wl-classify-status.auto{color:#236fbe;font-weight:650}
.wl-badge.auto{color:#236fbe;background:color-mix(in srgb,#236fbe 10%,transparent)}
.wl-badge.wl-auto-badge{white-space:normal;overflow:visible;line-height:1.3}
.wl-auto-reasons{margin:10px 0 0;padding:10px 12px;border-radius:10px;border:1px solid var(--wl-line);background:var(--wl-card);font-size:11.5px;line-height:1.7;color:var(--wl-sub)}
.wl-auto-reasons strong{display:block;font-size:11.5px;color:var(--wl-text);margin-bottom:3px}
.wl-auto-reasons ul{margin:0;padding-left:18px}
.wl-auto-reasons p{margin:5px 0 0;word-break:break-word}
.wl-auto-suggest{margin:10px 0 0;padding:10px 12px;border-radius:10px;border:1px dashed color-mix(in srgb,var(--wl-accent2) 45%,var(--wl-line));font-size:11.5px;line-height:1.7;color:var(--wl-text);display:flex;align-items:center;gap:9px;flex-wrap:wrap}
.wl-auto-suggest-actions{display:flex;align-items:center;gap:7px;flex-wrap:wrap;margin-left:auto}
.wl-auto-suggest-actions .wl-btn{height:32px;padding:0 11px;font-size:11.5px;line-height:1;border-radius:9px}
.wl-classify-panel .wl-manage-row{gap:8px}
.wl-classify-panel .wl-manage-row .wl-select{flex:1 1 320px;min-width:0;max-width:none;height:36px}
.wl-classify-panel .wl-manage-row .wl-btn{flex:none;height:36px;min-height:36px;padding:0 12px;font-size:12px;line-height:1;border-radius:10px}
.wl-classify-panel .wl-manage-row .wl-btn.primary{box-shadow:0 3px 9px rgba(59,80,215,.18)}
.wl-classify-panel .wl-msg{margin:9px 0 0}
`;

    function ensureStyle() {
      let el = document.getElementById('wl-browser-style');
      if (!el) {
        el = document.createElement('style');
        el.id = 'wl-browser-style';
        document.head.appendChild(el);
      }
      const allCss = CSS + LIST_CSS + SEARCH_CSS + TASK_CSS;
      if (el.textContent !== allCss) el.textContent = allCss;
    }

    function Icon({ size = 17, children, style, ...rest }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', style, ...rest,
      }, children);
    }
    function SearchIcon(props) { return h(Icon, props, h('circle', { cx: 11, cy: 11, r: 7 }), h('path', { d: 'm20 20-3.5-3.5' })); }
    function RefreshIcon({ spinning, ...props }) {
      return h(Icon, { ...props, className: spinning ? 'wl-spin' : undefined },
        h('path', { d: 'M20 6v5h-5' }), h('path', { d: 'M4 18v-5h5' }),
        h('path', { d: 'M6.1 9a7 7 0 0 1 11.6-2.5L20 9M4 15l2.3 2.5A7 7 0 0 0 18 15' }));
    }
    function CardViewIcon(props) { return h(Icon, props, h('rect', { x: 3, y: 4, width: 18, height: 7, rx: 2 }), h('rect', { x: 3, y: 14, width: 8, height: 6, rx: 2 }), h('rect', { x: 13, y: 14, width: 8, height: 6, rx: 2 })); }
    function ListViewIcon(props) { return h(Icon, props, h('path', { d: 'M8 6h13M8 12h13M8 18h13' }), h('circle', { cx: 3.5, cy: 6, r: .8, fill: 'currentColor', stroke: 'none' }), h('circle', { cx: 3.5, cy: 12, r: .8, fill: 'currentColor', stroke: 'none' }), h('circle', { cx: 3.5, cy: 18, r: .8, fill: 'currentColor', stroke: 'none' })); }
    function MinimalViewIcon(props) { return h(Icon, props, h('path', { d: 'M4 6h16M4 10.5h16M4 15h16M4 19.5h11' })); }
    function FolderIcon(props) { return h(Icon, props, h('path', { d: 'M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z' })); }
    function BookIcon(props) { return h(Icon, props, h('path', { d: 'M4 19.5A2.5 2.5 0 0 1 6.5 17H20' }), h('path', { d: 'M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2Z' })); }
    function LayersIcon(props) { return h(Icon, props, h('path', { d: 'm12 2 10 5-10 5L2 7Z' }), h('path', { d: 'm2 12 10 5 10-5M2 17l10 5 10-5' })); }
    function CheckIcon(props) { return h(Icon, props, h('path', { d: 'm4 12 5 5L20 6' })); }
    function ExternalIcon(props) { return h(Icon, props, h('path', { d: 'M14 3h7v7M10 14 21 3M21 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5' })); }
    function CloseIcon(props) { return h(Icon, props, h('path', { d: 'm6 6 12 12M18 6 6 18' })); }
    function PlusIcon(props) { return h(Icon, props, h('path', { d: 'M12 5v14M5 12h14' })); }
    function InfoIcon(props) { return h(Icon, props, h('circle', { cx: 12, cy: 12, r: 9 }), h('path', { d: 'M12 11v5M12 8h.01' })); }
    function ChevronDownIcon(props) { return h(Icon, props, h('path', { d: 'm6 9 6 6 6-6' })); }
    function ChevronRightIcon(props) { return h(Icon, props, h('path', { d: 'm9 6 6 6-6 6' })); }
    function TrashIcon(props) { return h(Icon, props, h('path', { d: 'M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13M10 11v5M14 11v5' })); }

    async function request(path, options = {}) {
      const { timeoutMs = 0, ...fetchOptions } = options;
      let timedOut = false;
      let timeoutId = null;
      let controller = null;
      if (timeoutMs > 0) {
        controller = new AbortController();
        timeoutId = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
        fetchOptions.signal = controller.signal;
      }
      let response;
      try { response = await fetch(API + path, { credentials: 'same-origin', ...fetchOptions }); }
      catch (error) {
        if (timedOut) throw new Error('请求超时，请确认 DSH 服务仍在运行后重试');
        if (error && error.name === 'AbortError') throw error;
        throw new Error('无法连接到 DSH 服务，请确认桌面端仍在运行');
      }
      finally { if (timeoutId) clearTimeout(timeoutId); }
      const contentType = response.headers.get('content-type') || '';
      let data = null;
      try { data = contentType.includes('json') ? await response.json() : await response.text(); }
      catch { data = null; }
      if (!response.ok) {
        const error = new Error(data && typeof data === 'object' && data.error ? data.error : `请求失败（HTTP ${response.status}）`);
        error.status = response.status;
        throw error;
      }
      if (typeof data === 'string') throw new Error('服务返回了非预期内容，请重新打开知识库面板');
      return data;
    }

    const formatNumber = (value) => Number.isFinite(Number(value)) ? Number(value).toLocaleString('zh-CN') : '—';
    const IMPORT_ACTIVE_KEY = 'dsh-workspace-library.import.active';
    const IMPORT_DISMISSED_KEY = 'dsh-workspace-library.import.dismissed';
    const QUALITY_ACTIVE_KEY = 'dsh-workspace-library.quality.active';
    const QUALITY_DISMISSED_KEY = 'dsh-workspace-library.quality.dismissed';
    function readImportMarker(key) {
      try { return typeof window !== 'undefined' && window.localStorage ? window.localStorage.getItem(key) || '' : ''; } catch { return ''; }
    }
    function writeImportMarker(key, value) {
      try {
        if (typeof window === 'undefined' || !window.localStorage) return;
        if (value) window.localStorage.setItem(key, value); else window.localStorage.removeItem(key);
      } catch { /* storage is only a recovery aid */ }
    }
    function importSummaryParts(job) {
      if (!job || !job.totals || job.state === 'interrupted') return [];
      const totals = job.totals;
      const parts = [`新增 ${formatNumber(totals.imported)} 篇`];
      if (Number(totals.updated)) parts.push(`更新 ${formatNumber(totals.updated)} 篇`);
      if (Number(totals.duplicates)) parts.push(`重复跳过 ${formatNumber(totals.duplicates)} 篇`);
      if (Number(totals.unchanged)) parts.push(`未变化 ${formatNumber(totals.unchanged)} 篇`);
      if (Number(totals.conflicts)) parts.push(`冲突 ${formatNumber(totals.conflicts)} 篇`);
      if (Number(totals.failed)) parts.push(`失败 ${formatNumber(totals.failed)} 项`);
      return parts;
    }
    function importOutcome(job) {
      if (!job || job.state === 'running') return 'running';
      if (job.state === 'interrupted' || job.state === 'error') return 'error';
      const totals = job.totals || {};
      if (Number(totals.failed || 0) > 0 || Number(totals.conflicts || 0) > 0 || job.embeddingError || job.ocrError || job.classificationError || job.qualityError || Number(job.quality?.newRiskDocuments || 0) > 0 || job.error) return 'warning';
      return 'done';
    }
    function importProgress(job) {
      if (!job) return 0;
      if (job.state === 'done') return 100;
      if (job.state === 'error' || job.state === 'interrupted') return 0;
      if (job.phase === 'scanning') return 98;
      if (job.phase === 'classifying') return 96;
      if (job.phase === 'indexing') return 92;
      const total = Number(job.current?.total || job.totalPaths || 0);
      if (job.current && total > 0) return Math.max(4, Math.min(88, Math.round(((Number(job.current.index || 1) - 1) / total) * 88)));
      return 6;
    }
    function compactNumber(value) {
      const n = Number(value);
      if (!Number.isFinite(n) || n < 0) return '—';
      if (n >= 100000000) return `${(n / 100000000).toLocaleString('zh-CN', { maximumFractionDigits: 2 })} 亿`;
      if (n >= 10000) return `${(n / 10000).toLocaleString('zh-CN', { maximumFractionDigits: 1 })} 万`;
      return formatNumber(n);
    }
    function formatBytes(bytes) {
      const n = Number(bytes);
      if (!Number.isFinite(n) || n <= 0) return '—';
      if (n < 1024) return `${n} B`;
      if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
      return `${(n / 1024 ** 2).toFixed(2)} MB`;
    }
    function formatDate(value) {
      if (!value) return '—';
      const d = new Date(value);
      if (Number.isNaN(d.getTime())) return '—';
      return new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
    }
    function formatTime(value) {
      if (!value) return '—';
      const d = new Date(value);
      if (Number.isNaN(d.getTime())) return '—';
      return new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
    }
    function shortDomain(value) {
      if (!value) return '未分类';
      return String(value).replace(/^\d{2}_/, '').replace(/^LS-DYNA /, 'LS-DYNA ');
    }
    function abstractLabel(source) { return source === 'source-abstract' ? '原文摘要' : '正文节录'; }
    function keywordTags(doc, limit = Infinity) {
      const typeParts = new Set(['PDF', 'CAJ', 'Word', 'Excel', 'PowerPoint', 'Markdown', 'TXT', 'HTML', 'OCR', '旧库', '原文']);
      const isFileTypeTag = (tag) => tag === doc.format || String(tag).split(/\s*·\s*/).every((part) => typeParts.has(part));
      return [...new Set(doc.tags || [])]
        .filter((tag) => tag && tag !== doc.domain && !isFileTypeTag(tag))
        .slice(0, limit);
    }
    const HIGHLIGHT_STOP_WORDS = new Set([
      'a', 'an', 'the', 'of', 'to', 'in', 'on', 'for', 'and', 'or', 'is', 'are', 'was', 'were', 'be', 'by', 'with',
      'as', 'at', 'from', 'that', 'this', 'it', 'its', 'what', 'which', 'how', 'why', 'when', 'where', 'who', 'does',
      'do', 'did', 'about', 'into', 'than', 'then', '一些', '一种', '主要', '什么', '为什么', '为何', '如何', '怎样',
      '怎么', '哪些', '哪个', '哪种', '哪里', '是否', '能否', '可否', '请问', '请', '介绍', '一下', '关于', '有关',
      '以及', '或者', '并且', '但是', '因为', '所以', '如果', '那么', '我们', '你', '我', '它', '它们', '他们',
      '可以', '需要', '应该', '有何', '有什么', '是多少', '多少', '哪些方面', '具体', '分别', '一些', '这种', '这些',
      '那些', '其中', '相关', '对应', '对于', '通过', '进行', '对比', '比较', '分析', '说明', '解释', '谈谈', '论述',
      '讨论', '列举', '总结', '归纳',
    ]);
    const HIGHLIGHT_STOP_CHARS = new Set([...'的 地 得 了 和 与 及 或 在 是 为 对 把 被 将 从 由 到 向 于 以 而 且 并 也 都 就 很 更 最 有 无 中 上 下 内 外 里 之 其 这 那 哪 何 吗 呢 啊 呀 吧 么 请']);
    const escapeHighlightRegExp = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const isHighlightStopToken = (token) => {
      const low = String(token || '').toLowerCase();
      if (!low || HIGHLIGHT_STOP_WORDS.has(low)) return true;
      return [...low].every((ch) => HIGHLIGHT_STOP_CHARS.has(ch));
    };

    /**
     * Original query words for presentation only. English keeps case-insensitive
     * literal tokens (including hyphens and symbols such as C++); Chinese uses
     * Intl word segmentation, joins consecutive meaningful words into a phrase,
     * and also keeps individual multi-character word tokens. Stop words/questions
     * are boundaries so we don't turn a sentence into individually lit characters.
     */
    function queryHighlightTerms(query) {
      const normalized = String(query ?? '').normalize('NFKC').trim();
      if (!normalized) return [];
      const found = new Set();
      const add = (term) => {
        const value = String(term || '').toLowerCase().trim();
        if (!value || found.size >= 96) return;
        found.add(value);
      };
      for (const raw of normalized.match(/[A-Za-z0-9][A-Za-z0-9+#./_-]*/g) || []) {
        const term = raw.toLowerCase().replace(/[._/-]+$/g, '');
        if (term && !HIGHLIGHT_STOP_WORDS.has(term)) add(term);
      }
      const wordLike = (segment) => /[\u3400-\u9fff\uf900-\ufaff]/u.test(segment);
      if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
        const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
        let phrase = '';
        let phraseEnd = -1;
        const flush = () => { if (phrase) add(phrase); phrase = ''; phraseEnd = -1; };
        for (const part of segmenter.segment(normalized)) {
          const raw = part.segment;
          if (!part.isWordLike) { flush(); continue; }
          const low = raw.toLowerCase();
          if (isHighlightStopToken(low)) { flush(); continue; }
          // ASCII terms were already collected above with their punctuation
          // (C++, LS-DYNA, 3.5, MPa). Do not also add the Intl fragments C/LS/DYNA.
          if (!wordLike(raw)) { flush(); continue; }
          if (phrase && part.index !== phraseEnd) flush();
          phrase += low;
          phraseEnd = part.index + raw.length;
          if ([...low].length >= 2) add(low);
        }
        flush();
      } else {
        for (const run of normalized.match(/[\u3400-\u9fff\uf900-\ufaff]+/g) || []) {
          let phrase = '';
          for (const ch of run) {
            if (HIGHLIGHT_STOP_CHARS.has(ch)) { if (phrase) add(phrase); phrase = ''; }
            else phrase += ch;
          }
          if (phrase) add(phrase);
        }
      }
      return [...found];
    }

    /** Paint literal occurrences only. Never highlights an inferred synonym. */
    function highlightSegments(text, terms) {
      const source = String(text ?? '');
      if (!source) return [];
      const unique = [...new Set((terms || []).map((term) => String(term || '').toLowerCase()).filter(Boolean))]
        .sort((a, b) => b.length - a.length);
      if (!unique.length) return [{ text: source, match: false }];
      const pattern = unique.map((term) => {
        const head = /^[a-z0-9]/i.test(term) ? '(?<![a-z0-9])' : '';
        const tail = /[a-z0-9]$/i.test(term) ? '(?![a-z0-9])' : '';
        return `${head}${escapeHighlightRegExp(term)}${tail}`;
      }).join('|');
      let regex;
      try { regex = new RegExp(pattern, 'gi'); } catch { return [{ text: source, match: false }]; }
      const spans = [];
      let match;
      while ((match = regex.exec(source)) !== null) {
        if (!match[0]) { regex.lastIndex += 1; continue; }
        const start = match.index;
        const end = start + match[0].length;
        const previous = spans[spans.length - 1];
        if (previous && start <= previous.end) previous.end = Math.max(previous.end, end);
        else spans.push({ start, end });
      }
      if (!spans.length) return [{ text: source, match: false }];
      const parts = [];
      let cursor = 0;
      for (const span of spans) {
        if (span.start > cursor) parts.push({ text: source.slice(cursor, span.start), match: false });
        parts.push({ text: source.slice(span.start, span.end), match: true });
        cursor = span.end;
      }
      if (cursor < source.length) parts.push({ text: source.slice(cursor), match: false });
      return parts;
    }

    function renderHighlightedText(text, terms) {
      const source = String(text ?? '');
      const parts = highlightSegments(source, terms);
      if (!parts.some((part) => part.match)) return source;
      return h(React.Fragment, null, ...parts.map((part, index) => part.match
        ? h('mark', { key: `hit-${index}`, className: 'wl-term-hit' }, part.text)
        : part.text));
    }

    const MATCH_KIND_HINT = {
      lexical: '词面命中：标题或摘要中有与当前查询字面相同的词；高亮仅用于定位，不等于语义蕴含或事实证明。',
      semantic: '语义召回：标题与摘要中未发现当前查询的字面词；这是向量或混合排序返回的语义候选，并非逐字命中证据。',
    };
    function matchKindForDoc(doc, terms) {
      const visible = `${doc.title || ''}\n${doc.abstract || ''}`;
      return highlightSegments(visible, terms).some((part) => part.match) ? 'lexical' : 'semantic';
    }
    function MatchKindBadge({ kind }) {
      if (kind !== 'lexical' && kind !== 'semantic') return null;
      return h('span', { className: `wl-matchkind wl-matchkind-${kind}`, 'data-match-kind': kind, title: MATCH_KIND_HINT[kind] },
        kind === 'lexical' ? '词面命中' : '语义召回');
    }
    const RUNTIME_TONE = {
      ready: 'green', unavailable: 'red', disabled: 'orange', error: 'red', loading: 'yellow',
      unloaded: 'gray', stopped: 'gray', stopping: 'yellow',
    };
    const DEFAULT_RUNTIME_MODELS = {
      embedding: 'Nemotron-3-Embed-1B-BF16',
      reranker: 'Qwen3-Reranker-0.6B',
      ocr: 'MinerU 4.4.6',
    };
    function runtimeModelNames(runtime) {
      const e = runtime?.embedding || {};
      const r = runtime?.reranker || {};
      const o = runtime?.ocr || {};
      const mineru = String(o.engine || '').match(/MinerU(?:\s+\d[\w.+-]*)?/i);
      return {
        embedding: e.model || DEFAULT_RUNTIME_MODELS.embedding,
        reranker: r.model || DEFAULT_RUNTIME_MODELS.reranker,
        ocr: mineru ? mineru[0] : DEFAULT_RUNTIME_MODELS.ocr,
      };
    }
    const LIVE_STATES = new Set(['ready', 'loading', 'error', 'unloaded', 'stopping']);
    function applyRuntimeHeartbeat(runtime, heartbeat) {
      if (!runtime || !heartbeat) return runtime;
      const next = { ...runtime, error: null, checkedAt: new Date().toISOString() };
      for (const key of ['embedding', 'reranker', 'ocr']) {
        const hb = heartbeat[key];
        if (!hb || typeof hb.state !== 'string') continue;
        const current = next[key] || {};
        const item = {
          ...current, lifecycle: hb.state, lifecycleError: hb.error ?? null,
          loadedAt: hb.readyAt ?? null, loadMs: hb.loadMs ?? null,
        };
        if (key === 'embedding') {
          if (current.available !== false && current.backend === 'nemotron' && LIVE_STATES.has(hb.state)) item.state = hb.state;
        } else if (key === 'reranker') {
          if (current.enabled && current.available && LIVE_STATES.has(hb.state)) item.state = hb.state;
        } else if (current.enabled && current.available) {
          item.state = { ready: 'ready', starting: 'loading', stopping: 'stopping', error: 'error' }[hb.state] || (hb.state === 'checking' ? current.state || 'loading' : 'stopped');
        }
        next[key] = item;
      }
      return next;
    }
    function runtimePills(runtime, loading = false, requestError = '') {
      const names = [['embedding', '嵌入模型'], ['reranker', '重排模型'], ['ocr', 'OCR']];
      const modelNames = runtimeModelNames(runtime);
      const pill = (key, name, state, tone, status, detail) => ({
        key, state, tone, label: `${name} · ${modelNames[key]}`, status, detail,
      });
      if (loading) return names.map(([key, name]) => pill(key, name, 'loading', 'yellow', '正在检测…', '正在检测本地模型、运行时与索引状态'));
      const error = requestError || runtime?.error;
      if (error) return names.map(([key, name]) => pill(key, name, 'error', 'red', '检测失败', `运行状态检测失败：${String(error)}`));

      const e = runtime?.embedding || {};
      const r = runtime?.reranker || {};
      const o = runtime?.ocr || {};
      const eState = e.state || (e.ready === true && e.modelAvailable !== false ? 'ready' : 'unavailable');
      const rState = r.state || (!r.enabled ? 'disabled' : r.available ? 'ready' : 'unavailable');
      const oState = o.state || (!o.enabled ? 'disabled' : o.available ? 'ready' : 'unavailable');
      const lifecycleError = (item) => item.lifecycleError || item.reason || '未知错误';
      const embedding = eState === 'ready'
        ? { status: '运行中', detail: `已加载常驻 · 语义嵌入可用 · ${e.provider || '本地'} · ${formatNumber(e.documents)} 篇 / ${formatNumber(e.chunks)} 块` }
        : eState === 'loading'
          ? { status: '正在加载…', detail: '正在将本地嵌入模型载入内存与显存，完成后语义检索可用' }
          : eState === 'unloaded' || eState === 'stopped'
            ? { status: '未运行', detail: '常驻模型当前未占用内存；进入知识库页面或进行语义检索时会自动加载' }
            : eState === 'stopping'
              ? { status: '正在卸载…', detail: '离开知识库一段时间后正在释放嵌入模型占用的内存与显存' }
              : eState === 'error'
                ? { status: '加载失败', detail: `常驻模型加载失败：${lifecycleError(e)}。重新进入知识库可重试；若持续失败请检查模型环境。` }
                : eState === 'unavailable'
                  ? { status: '不可用', detail: `${e.reason || '原因未知'}。向量索引：${e.ready ? '文件完整' : '未就绪或不完整'}；模型环境：${e.modelAvailable ? '可用' : '不可用'}。` }
                  : eState === 'disabled'
                    ? { status: '已停用', detail: '嵌入模型已被用户主动停用' }
                    : { status: '状态未知', detail: '未能取得嵌入模型与索引状态' };
      const reranker = rState === 'ready'
        ? { status: '运行中', detail: `已加载常驻 · 重排可用 · 候选前 ${formatNumber(r.candidates)} 条 · 最长 ${formatNumber(r.maxLength)} tokens` }
        : rState === 'disabled'
          ? { status: '已停用', detail: '当前配置未启用重排；检索会直接使用召回顺序' }
          : rState === 'loading'
            ? { status: '正在加载…', detail: '正在将本地重排模型载入内存与显存' }
            : rState === 'unloaded' || rState === 'stopped'
              ? { status: '未运行', detail: '重排已启用，当前未占用内存；进入知识库页面或进行语义检索时会自动加载' }
              : rState === 'stopping'
                ? { status: '正在卸载…', detail: '离开知识库一段时间后正在释放重排模型占用的内存与显存' }
                : rState === 'error'
                  ? { status: '加载失败', detail: `常驻模型加载失败：${lifecycleError(r)}。重新进入知识库可重试；若持续失败请检查模型环境。` }
                  : rState === 'unavailable'
                    ? { status: '不可用', detail: `重排已启用但不可用：${r.reason || '原因未知'}，检索会降级为不使用重排。` }
                    : { status: '状态未知', detail: '未能取得重排模型状态' };
      const ocr = oState === 'ready'
        ? { status: '运行中', detail: `${o.engine || '本地 OCR 引擎'} · 正在处理新增文献所需服务` }
        : oState === 'disabled'
          ? { status: '已停用', detail: '当前配置未启用 OCR' }
          : oState === 'loading'
            ? { status: '正在加载…', detail: '正在启动本地 MinerU 服务，仅用于新增知识时处理扫描件' }
            : oState === 'stopping'
              ? { status: '正在卸载…', detail: '文献处理已结束，正在释放 MinerU 占用的内存与显存' }
              : oState === 'stopped' || oState === 'unloaded'
                ? { status: '未运行', detail: '当前未运行、不占用内存；点击“新增知识”处理文献时才会加载，完成后自动关闭' }
                : oState === 'error'
                  ? { status: '运行异常', detail: `本地 MinerU 服务异常：${lifecycleError(o)}` }
                  : oState === 'unavailable'
                    ? { status: '不可用', detail: `OCR 已启用但不可用：${o.reason || '原因未知'}。${o.engine || ''}` }
                    : { status: '状态未知', detail: '未能取得 OCR 状态' };
      return [
        pill('embedding', '嵌入模型', eState, RUNTIME_TONE[eState] || 'red', embedding.status, embedding.detail),
        pill('reranker', '重排模型', rState, RUNTIME_TONE[rState] || 'red', reranker.status, reranker.detail),
        pill('ocr', 'OCR', oState, RUNTIME_TONE[oState] || 'red', ocr.status, ocr.detail),
      ];
    }
    function RuntimeStatus({ runtime, loading = false, error = '' }) {
      const [popup, setPopup] = useState(null);
      const pills = runtimePills(runtime, loading, error);
      const place = (event, key) => {
        const viewportWidth = window.innerWidth || 1280;
        const viewportHeight = window.innerHeight || 720;
        const width = Math.min(360, viewportWidth - 24);
        const left = Math.max(12, Math.min(event.clientX + 14, viewportWidth - width - 12));
        const top = event.clientY > viewportHeight - 120 ? Math.max(12, event.clientY - 112) : event.clientY + 18;
        return { key, left, top, width };
      };
      const active = popup ? pills.find((pill) => pill.key === popup.key) : null;
      return h(React.Fragment, null,
        pills.map((pill) => h('span', {
          key: pill.key, className: `wl-runtime-pill wl-runtime-${pill.tone}`, 'data-runtime': pill.key,
          'data-state': pill.state, 'data-tone': pill.tone, 'aria-label': `${pill.label}。${pill.status}。${pill.detail}`,
          onMouseEnter: (event) => setPopup(place(event, pill.key)),
          onMouseMove: (event) => setPopup((current) => current && current.key === pill.key ? place(event, pill.key) : current),
          onMouseLeave: () => setPopup((current) => current && current.key === pill.key ? null : current),
        }, h('span', { className: `wl-dot ${pill.tone}`, 'aria-hidden': 'true' }), pill.label)),
        popup && active ? (() => {
          const tip = h('div', {
          className: 'wl-runtime-pop', role: 'tooltip',
          style: { left: `${popup.left}px`, top: `${popup.top}px`, width: `${popup.width}px` },
          }, h('div', { className: 'wl-runtime-pop-head' }, h('span', { className: `wl-dot ${active.tone}`, 'aria-hidden': 'true' }), active.label),
          h('div', { className: 'wl-runtime-pop-status' }, active.status),
          h('div', { className: 'wl-runtime-pop-detail' }, active.detail));
          const portalRoot = document.querySelector('.wl-root');
          return createPortal && portalRoot ? createPortal(tip, portalRoot) : tip;
        })() : null);
    }

    function SidebarIcon({ size = 16 }) {
      return h(Icon, { size }, h('path', { d: 'M4 19.5A2.5 2.5 0 0 1 6.5 17H20' }),
        h('path', { d: 'M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2Z' }),
        h('path', { d: 'M8 7h8M8 11h6', strokeWidth: 1.5 }));
    }

    function EmptyState({ cleared, onClear }) {
      return h('div', { className: 'wl-empty' },
        h(BookIcon, { size: 34, style: { opacity: 0.48, marginBottom: 10 } }),
        h('strong', null, '没有找到匹配的知识文档'),
        h('p', null, '可以缩短搜索词，或切换集合、领域标签与格式。'),
        h('button', { type: 'button', className: 'wl-btn primary', onClick: onClear }, '清空筛选条件'));
    }

    function biblioDraft(detail) {
      const fields = detail?.metadata?.fields || {};
      return {
        title: String(fields.title?.value ?? detail?.title ?? ''),
        authors: (Array.isArray(fields.authors?.value) ? fields.authors.value : (detail?.authors || [])).join('\n'),
        year: fields.year?.value === null || fields.year?.value === undefined || fields.year?.value === ''
          ? '' : String(fields.year.value),
        doi: String(fields.doi?.value ?? detail?.doi ?? ''),
      };
    }

    function parseAuthorLines(text) {
      const raw = String(text || '').trim();
      if (!raw) return [];
      const parts = raw.includes('\n') ? raw.split(/\r?\n/) : raw.split(/[，,；;]/);
      return parts.map((name) => name.trim()).filter(Boolean);
    }

    function biblioChanges(detail, draft) {
      const fields = detail?.metadata?.fields || {};
      const changed = {};
      const title = String(draft.title || '').trim();
      if (title && title !== String(fields.title?.value ?? detail?.title ?? '')) changed.title = title;
      const authors = parseAuthorLines(draft.authors);
      const currentAuthors = Array.isArray(fields.authors?.value) ? fields.authors.value : (detail?.authors || []);
      if (authors.join('\n') !== currentAuthors.join('\n')) changed.authors = authors;
      const year = String(draft.year || '').trim();
      const currentYear = fields.year?.value === null || fields.year?.value === undefined ? '' : String(fields.year.value);
      if (year !== currentYear) changed.year = year;
      const doi = String(draft.doi || '').trim();
      if (doi !== String(fields.doi?.value ?? detail?.doi ?? '')) changed.doi = doi || null;
      return changed;
    }

    function BibliographicEditor({ detail, onSaved }) {
      const [draft, setDraft] = useState(() => biblioDraft(detail));
      const [saving, setSaving] = useState(false);
      const [resetting, setResetting] = useState(false);
      const [error, setError] = useState('');
      const [message, setMessage] = useState('');
      if (!detail) return null;
      const metadata = detail.metadata || { fields: {} };
      const fields = metadata.fields || {};
      const changed = biblioChanges(detail, draft);
      const changedCount = Object.keys(changed).length;
      const hasManual = (metadata.manualFields || []).length > 0;
      const busy = saving || resetting;
      const setField = (key) => (event) => {
        const value = event.target.value;
        setDraft((previous) => ({ ...previous, [key]: value }));
        setMessage('');
      };
      const adopt = (key, value) => {
        setDraft((previous) => ({ ...previous, [key]: key === 'authors' ? (Array.isArray(value) ? value.join('\n') : String(value || '')) : String(value ?? '') }));
        setMessage('');
      };
      const save = async () => {
        if (busy || changedCount === 0) return;
        setSaving(true); setError(''); setMessage('');
        try {
          const result = await request('/metadata-save', {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id: detail.id, fields: changed }),
          });
          if (!result?.document) throw new Error('服务未返回更新后的文档');
          setDraft(biblioDraft(result.document));
          setMessage('已保存。卡片、关键词检索和详情现在使用同一套显示值；原始 PDF、Markdown 和向量索引没有改写。');
          if (typeof onSaved === 'function') onSaved(result.document, result.overview);
        } catch (err) { setError(err.message || String(err)); }
        finally { setSaving(false); }
      };
      const reset = async () => {
        if (busy) return;
        setResetting(true); setError(''); setMessage('');
        try {
          const result = await request('/metadata-reset', {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id: detail.id, fields: metadata.manualFields || [] }),
          });
          if (!result?.document) throw new Error('服务未返回更新后的文档');
          setDraft(biblioDraft(result.document));
          setMessage(metadata.manualFields?.length ? '已撤销本页人工修改，恢复为自动识别值或目录原值。' : '没有需要撤销的修改。');
          if (typeof onSaved === 'function') onSaved(result.document, result.overview);
        } catch (err) { setError(err.message || String(err)); }
        finally { setResetting(false); }
      };
      const status = (key, meta) => {
        if (meta?.manual) return h('div', { className: 'wl-biblio-status manual' }, '已人工确认 · 用于卡片和搜索');
        if (meta?.origin === 'auto') return h('div', { className: 'wl-biblio-status auto' }, '本地规则自动识别 · 可修正');
        if (key === 'title') return h('div', { className: 'wl-biblio-status' }, metadata.titlePolicy === 'suggest'
          ? '人工分类目录的原题名已保留；自动建议未覆盖，请核对后采用。'
          : '尚未可靠识别，暂保留目录原题名。');
        if (meta?.suggestion) return h('div', { className: 'wl-biblio-status' }, '本地有识别建议，尚未采用；请核对原页后填入并保存。');
        if ((meta?.status === 'unresolved' || meta?.status === 'abstained') && metadata.autoVersion) return h('div', { className: 'wl-biblio-status unresolved' }, '未可靠识别 · 留空待核对');
        return h('div', { className: 'wl-biblio-status' }, '尚无自动识别结果');
      };
      const suggest = (key, meta) => {
        if (!meta?.suggestion) return null;
        const current = key === 'authors'
          ? (Array.isArray(meta.value) ? meta.value : []).join('\n')
          : String(draft[key] ?? '');
        const proposed = key === 'authors' ? (Array.isArray(meta.suggestion) ? meta.suggestion.join('\n') : String(meta.suggestion)) : String(meta.suggestion);
        if (proposed === current) return null;
        const label = key === 'authors' ? (Array.isArray(meta.suggestion) ? meta.suggestion.join('；') : String(meta.suggestion)) : proposed;
        return h('div', { className: 'wl-biblio-suggest' }, `识别建议：${label || '（空）'}`,
          h('button', { type: 'button', onClick: () => adopt(key, meta.suggestion), disabled: busy }, '填入'));
      };
      const evidence = (meta) => {
        const items = meta?.auto?.evidence || [];
        if (!items.length) return null;
        return h('details', { className: 'wl-biblio-evidence' },
          h('summary', null, `查看原页依据（${items.length} 段）`),
          h('ul', null, items.map((item, index) => h('li', { key: `${keyOfEvidence(item)}-${index}` },
            `第 ${item.page || 1} 页 · `, h('q', null, String(item.text || '').slice(0, 220)),
            item.bbox ? ` · 位置 ${item.bbox.join(', ')}` : ''))));
      };
      const keyOfEvidence = (item) => `${item.page}-${item.bbox || ''}`;
      const fieldBlock = (key, label, control, extraClass = '') => h('div', { className: `wl-biblio-field${extraClass ? ` ${extraClass}` : ''}` },
        h('label', { htmlFor: `wl-biblio-${key}` }, label),
        control,
        status(key, fields[key]),
        suggest(key, fields[key]),
        evidence(fields[key]));
      return h('section', { className: 'wl-biblio', 'aria-label': '书目信息与人工确认' },
        h('div', { className: 'wl-biblio-head' },
          h('h3', { className: 'wl-biblio-title' }, '书目信息（卡片显示值）'),
          h('span', { className: 'wl-biblio-note', style: { margin: 0 } }, metadata.available ? '本地规则 + 人工确认' : '尚未识别')),
        h('p', { className: 'wl-biblio-note' }, '自动识别可能有误：只覆盖知识库中的卡片显示和检索用显示值，不改写原始 PDF、Markdown 或向量索引。修正后请点“保存并确认修改”。'),
        h('div', { className: 'wl-biblio-grid' },
          fieldBlock('title', '题名', h('textarea', {
            id: 'wl-biblio-title', value: draft.title, onChange: setField('title'), disabled: busy,
            'aria-label': '题名', placeholder: '请核对并填写原页题名',
          }), 'wide'),
          fieldBlock('authors', '作者（每行一位，按原页顺序）', h('textarea', {
            id: 'wl-biblio-authors', value: draft.authors, onChange: setField('authors'), disabled: busy,
            'aria-label': '作者，每行一位', placeholder: '识别不到或不确定时请留空或人工填写',
          }), 'wide'),
          fieldBlock('year', '出版年份', h('input', {
            id: 'wl-biblio-year', type: 'text', inputMode: 'numeric', value: draft.year, onChange: setField('year'), disabled: busy,
            'aria-label': '出版年份（四位数字，不确定留空）', placeholder: '四位数字；原页未印请留空',
          })),
          fieldBlock('doi', 'DOI', h('input', {
            id: 'wl-biblio-doi', type: 'text', value: draft.doi, onChange: setField('doi'), disabled: busy,
            'aria-label': 'DOI（不确定留空）', placeholder: '10.xxxx/...；不确定或原页未印请留空',
          }), 'wide')),
        h('div', { className: 'wl-biblio-actions' },
          hasManual ? h('button', { type: 'button', className: 'wl-btn ghost', onClick: reset, disabled: busy },
            resetting ? h('span', { className: 'wl-spin' }) : null, resetting ? '正在撤销…' : '撤销本页人工修改') : null,
          h('button', { type: 'button', className: 'wl-btn primary', onClick: save, disabled: busy || changedCount === 0 },
            saving ? h('span', { className: 'wl-spin' }) : null, saving ? '正在保存…' : (changedCount ? `保存并确认修改（${changedCount} 项）` : '已保存')),
        ),
        error ? h('div', { className: 'wl-msg err wl-biblio-error', role: 'alert' }, `保存失败：${error}`) : null,
        message ? h('div', { className: 'wl-biblio-msg', role: 'status' }, message) : null);
    }

    function ClassificationEditor({ detail, categories = [], onChanged }) {
      const current = detail?.category || '';
      const [target, setTarget] = useState(current);
      const [saving, setSaving] = useState(false);
      const [resetting, setResetting] = useState(false);
      const [error, setError] = useState('');
      const [message, setMessage] = useState('');
      if (!detail || detail.collection !== '文献') return null;
      const classification = detail.classification || {};
      const auto = classification.auto || null;
      const suggestedId = auto?.suggestedCategoryId || auto?.categoryId || null;
      const suggestedCategory = suggestedId ? categories.find((item) => item.id === suggestedId) : null;
      const autoMatched = Array.isArray(auto?.signals?.keyword?.top?.[0]?.matched)
        ? auto.signals.keyword.top[0].matched : (Array.isArray(auto?.signals?.keyword?.terms) ? auto.signals.keyword.terms : []);
      const busy = saving || resetting;
      const dirty = (target || '') !== current;
      const canConfirmAuto = classification.origin === 'auto' && !dirty;
      const assign = async (nextTarget, mode = 'apply') => {
        if (busy) return;
        const desired = nextTarget === undefined ? target : nextTarget;
        const confirmingAuto = mode === 'confirm-auto';
        const confirmingSuggestion = mode === 'confirm-suggestion';
        if (mode === 'apply' && !dirty) return;
        if (confirmingSuggestion && !suggestedCategory) return;
        setSaving(true); setError(''); setMessage('');
        try {
          const result = await request('/classification-assign', {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id: detail.id, categoryId: desired || null }),
          });
          if (!result?.document || !result?.overview) throw new Error('服务未返回更新后的分类');
          setTarget(result.document.category || '');
          setMessage(confirmingAuto
            ? '已核对并确认此分类为人工确认归类。之后重新运行自动识别也会保留你的确认；如改变主意，可点“撤销分类修改”恢复自动结果。'
            : confirmingSuggestion
            ? '已确认采用本地建议分类，并作为人工确认归类保存；如改变主意，可点“撤销分类修改”恢复识别建议。'
            : '已更新归类。领域标签、筛选、卡片和检索结果现在使用同一套显示值；原始文件、Markdown 和向量索引没有改写。');
          if (typeof onChanged === 'function') onChanged(result.document, result.overview);
        } catch (err) { setError(err.message || String(err)); }
        finally { setSaving(false); }
      };
      const apply = () => assign(target, canConfirmAuto ? 'confirm-auto' : 'apply');
      const confirmSuggestion = () => assign(suggestedId, 'confirm-suggestion');
      const reset = async () => {
        if (busy) return;
        setResetting(true); setError(''); setMessage('');
        try {
          const result = await request('/classification-reset', {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: detail.id }),
          });
          if (!result?.document || !result?.overview) throw new Error('服务未返回更新后的分类');
          setTarget(result.document.category || '');
          setMessage(result.document.classification?.auto?.dismissed && result.document.classification?.origin === 'none'
            ? '已撤销自动归类，保留为未分类；没有改动原文、目录或向量，之后仍可人工归类或重新运行自动分类。'
            : result.document.classification?.origin === 'auto'
            ? '已撤销本页人工归类，恢复为本地自动识别结果；仍可改选或重新确认。'
            : '已撤销本页人工归类，恢复为原有目录、迁移后的归类或未分类。');
          if (typeof onChanged === 'function') onChanged(result.document, result.overview);
        } catch (err) { setError(err.message || String(err)); }
        finally { setResetting(false); }
      };
      let statusText = '尚未归类 · 显示为未分类';
      let statusClass = 'wl-classify-status';
      if (classification.origin === 'manual') { statusText = '已人工归类 · 用于领域标签、筛选和卡片显示；可撤销'; statusClass += ' manual'; }
      else if (classification.origin === 'auto') { statusText = '本地自动归类 · 两条独立信号一致且达到门槛，自动采用；如不正确可改选或撤销'; statusClass += ' auto'; }
      else if (classification.origin === 'directory') statusText = '按原有人工目录归类 · 可调整';
      else if (classification.origin === 'fallback') statusText = '原分类已删除，保留迁移后的归类 · 可重新选择';
      else if (auto?.dismissed) statusText = '已撤销自动归类 · 保留未分类，上次识别结果不再作为分类或建议显示；仍可人工归类或重新运行自动识别';
      else if (auto?.status === 'abstained') statusText = '未自动归类 · 两条信号未同时过门槛，只保留候选，等待人工确认';
      const autoReasons = Array.isArray(auto?.reasons) ? auto.reasons.filter(Boolean) : [];
      const showSuggestion = classification.origin === 'none' && auto?.status === 'abstained' && !auto?.dismissed && suggestedCategory;
      return h('section', { className: 'wl-classify-panel', 'aria-label': '文献分类（人工归架）' },
        h('h3', null, '文献分类（人工归架）'),
        h('p', { className: 'wl-manage-note' }, '本地自动识别只采用“作者关键词”和“全文内容向量”两条独立信号一致且都过门槛的结果；把握不够只留建议，不猜。选择分类后点“应用分类”即人工确认；只改变知识库里的分类、领域标签、筛选和卡片显示，不改原始 PDF、Markdown、向量索引或磁盘目录。'),
        h('div', { className: 'wl-manage-row' },
          h('label', { htmlFor: 'wl-classify-target' }, '归入分类'),
          h('select', {
            id: 'wl-classify-target', className: 'wl-select', value: target, disabled: busy,
            'aria-label': '归入分类', onChange: (event) => { setTarget(event.target.value); setError(''); setMessage(''); },
          },
          h('option', { value: '' }, '未分类（仅保留在文献集合）'),
          categories.map((item) => h('option', { key: item.id, value: item.id }, `${item.name}（${Number(item.count || 0)} 篇）`))),
          h('button', { type: 'button', className: 'wl-btn primary wl-classify-apply', onClick: apply, disabled: busy || (!dirty && !canConfirmAuto) },
            saving ? h('span', { className: 'wl-spin' }) : null,
            saving ? (canConfirmAuto ? '正在确认…' : '正在应用…') : (canConfirmAuto ? '核对无误，确认分类' : '应用分类')),
          classification.origin === 'manual' || classification.origin === 'auto' ? h('button', { type: 'button', className: 'wl-btn ghost', onClick: reset, disabled: busy },
            resetting ? h('span', { className: 'wl-spin' }) : null, resetting ? '正在撤销…' : (classification.origin === 'auto' ? '撤销自动归类' : '撤销分类修改')) : null),
        h('div', { className: statusClass }, statusText),
        showSuggestion ? h('div', { className: 'wl-auto-suggest' },
          h('span', null, `本地识别建议归入「${suggestedCategory.name}」。这只是候选，尚未作为确定分类显示；请核对后再确认。`),
          h('div', { className: 'wl-auto-suggest-actions' },
            target !== suggestedId ? h('button', { type: 'button', className: 'wl-btn ghost', onClick: () => { setTarget(suggestedId); setError(''); setMessage('已填入识别建议，请核对后点“应用分类”人工确认。'); } }, '填入建议分类') : null,
            h('button', { type: 'button', className: 'wl-btn primary wl-confirm-suggestion', onClick: confirmSuggestion, disabled: busy },
              saving ? h('span', { className: 'wl-spin' }) : null, saving ? '正在确认…' : '确认采用建议'))) : null,
        autoReasons.length || autoMatched.length ? h('div', { className: 'wl-auto-reasons' },
          h('strong', null, auto?.dismissed ? '上次本地自动识别的依据（已撤销，不再自动采用）' : '最近一次本地自动识别依据'),
          autoReasons.length ? h('ul', null, autoReasons.map((reason, index) => h('li', { key: index }, reason))) : null,
          autoMatched.length ? h('p', null, `命中的作者关键词：${autoMatched.join('、')}`) : null,
          h('p', null, '自动结果来自本地规则与本地向量模型，可能受缺少关键词、PDF 文本层缺字或学科交叉影响；最终以人工确认为准。')) : null,
        error ? h('div', { className: 'wl-msg err', role: 'alert' }, `分类修改失败：${error}`) : null,
        message ? h('div', { className: 'wl-msg ok', role: 'status' }, message) : null);
    }

    function ClassificationManager({ data, onClose, onChanged }) {
      const categories = Array.isArray(data?.classification?.categories) ? data.classification.categories : [];
      const unclassifiedCount = data?.classification?.unclassified?.count
        ?? Object.values(data?.docs || {}).filter((doc) => doc?.collection === '文献' && !doc.category).length;
      const [newName, setNewName] = useState('');
      const [editingId, setEditingId] = useState(null);
      const [editName, setEditName] = useState('');
      const [deletingId, setDeletingId] = useState(null);
      const [mergeTarget, setMergeTarget] = useState('');
      const [busy, setBusy] = useState('');
      const [error, setError] = useState('');
      const [message, setMessage] = useState('');
      useEffect(() => {
        const onKey = (event) => { if (event.key === 'Escape' && !busy) onClose(); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
      }, [busy, onClose]);
      const run = async (kind, path, body, success) => {
        if (busy) return null;
        setBusy(kind); setError(''); setMessage('');
        try {
          const result = await request(path, {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
          });
          if (!result?.overview) throw new Error('服务未返回更新后的分类');
          if (typeof onChanged === 'function') onChanged(result.overview);
          setMessage(typeof success === 'function' ? success(result) : success);
          return result;
        } catch (err) { setError(err.message || String(err)); return null; }
        finally { setBusy(''); }
      };
      const create = async (event) => {
        if (event?.preventDefault) event.preventDefault();
        const name = newName.trim();
        if (!name) { setError('请先填写新分类名称'); return; }
        const result = await run('create', '/classification-create', { name }, `已新建分类「${name}」。可在文献详情里把文献归入该分类，或把已有分类合并过来。`);
        if (result) setNewName('');
      };
      const startEdit = (category) => {
        setEditingId(category.id); setEditName(category.name); setDeletingId(null); setMergeTarget('');
        setError(''); setMessage('');
      };
      const saveRename = async (category) => {
        const name = editName.trim();
        if (!name) { setError('分类名不能为空'); return; }
        const result = await run('rename', '/classification-rename', { id: category.id, name }, `已把分类显示名改为「${name}」。原有归类、磁盘目录、原始文件和向量索引没有改动。`);
        if (result) setEditingId(null);
      };
      const startDelete = (category) => {
        setDeletingId(category.id); setMergeTarget(''); setEditingId(null); setError(''); setMessage('');
      };
      const confirmDelete = async (category) => {
        const targetCategory = mergeTarget ? categories.find((item) => item.id === mergeTarget) : null;
        const result = await run('delete', '/classification-delete', { id: category.id, moveTo: mergeTarget || null }, (payload) => {
          const moved = Number(payload.moved || 0);
          const movedText = moved > 0 ? `${moved} 篇文献${targetCategory ? `并入「${targetCategory.name}」` : '移到未分类'}` : '没有文献受影响';
          return `已删除分类「${category.name}」，${movedText}。原始 PDF、Markdown、向量索引和磁盘目录没有改动。`;
        });
        if (result) { setDeletingId(null); setMergeTarget(''); }
      };
      const row = (category) => {
        const deleting = deletingId === category.id;
        const editing = editingId === category.id;
        const others = categories.filter((item) => item.id !== category.id);
        return h('div', { key: category.id, className: 'wl-cat-row', 'data-category-id': category.id },
          h('div', { className: 'wl-cat-row-main' },
            h('div', { className: 'wl-cat-name' }, category.name),
            h('button', { type: 'button', className: `wl-cat-kind${category.custom ? ' custom' : ''}`, title: category.custom ? '在知识库中新建的分类' : '来自原有人工维护的文献目录', onClick: () => { setError(''); setMessage(''); } }, category.custom ? '自定义' : '原目录'),
            h('span', { className: 'wl-cat-meta' }, `${formatNumber(category.count || 0)} 篇`),
            h('div', { className: 'wl-cat-actions' },
              h('button', { type: 'button', className: 'wl-btn ghost', disabled: !!busy, onClick: () => startEdit(category) }, editing ? '正在改名' : '改名'),
              h('button', { type: 'button', className: 'wl-btn ghost', disabled: !!busy, onClick: () => startDelete(category), title: '删除分类，可把这批文献移到未分类或合并到其他分类' }, deleting ? '正在删除' : '删除 / 合并…'))),
          editing ? h('div', { className: 'wl-cat-edit' },
            h('input', {
              className: 'wl-cat-input', value: editName, disabled: !!busy, 'aria-label': `分类新名称：${category.name}`,
              placeholder: '输入新的分类显示名（1–40 字）', onChange: (event) => { setEditName(event.target.value); setError(''); setMessage(''); },
              onKeyDown: (event) => { if (event.key === 'Enter') { event.preventDefault(); saveRename(category); } if (event.key === 'Escape') { event.stopPropagation(); setEditingId(null); setError(''); } },
            }),
            h('button', { type: 'button', className: 'wl-btn primary', disabled: !!busy, onClick: () => saveRename(category) }, busy === 'rename' ? h('span', { className: 'wl-spin' }) : null, busy === 'rename' ? '正在保存…' : '保存名称'),
            h('button', { type: 'button', className: 'wl-btn ghost', disabled: !!busy, onClick: () => { setEditingId(null); setError(''); } }, '取消')) : null,
          deleting ? h('div', { className: 'wl-cat-merge' },
            h('p', null, category.custom
              ? `将归档并删除这个自定义分类。${Number(category.count || 0)} 篇文献当前归在这里，请选择如何处理它们；删除分类与迁移归属本身不移动磁盘文件。`
              : `将归档原目录分类「${category.name}」并迁移知识库里的归类；不改磁盘目录、原始文件或向量索引。${Number(category.count || 0)} 篇文献当前归在这里，请选择如何处理它们。`),
            h('div', { className: 'wl-cat-merge-row' },
              h('label', { htmlFor: `wl-cat-merge-${category.id}` }, '这些文献的去向'),
              h('select', {
                id: `wl-cat-merge-${category.id}`, className: 'wl-select', value: mergeTarget, disabled: !!busy,
                'aria-label': `删除「${category.name}」后文献的去向`,
                onChange: (event) => { setMergeTarget(event.target.value); setError(''); },
              },
              h('option', { value: '' }, `移到未分类（${formatNumber(unclassifiedCount)} 篇已有）`),
              others.map((item) => h('option', { key: item.id, value: item.id }, `合并并入：${item.name}`))),
              h('button', { type: 'button', className: 'wl-btn danger', disabled: !!busy, onClick: () => confirmDelete(category) },
                busy === 'delete' ? h('span', { className: 'wl-spin' }) : h(TrashIcon, { size: 13 }),
                busy === 'delete' ? '正在处理…' : (mergeTarget ? '确认删除并合并' : '确认删除并移到未分类')),
              h('button', { type: 'button', className: 'wl-btn ghost', disabled: !!busy, onClick: () => { setDeletingId(null); setMergeTarget(''); setError(''); } }, '取消'))) : null);
      };
      return h('div', {
        className: 'wl-overlay', role: 'presentation',
        onMouseDown: (event) => { if (event.target === event.currentTarget && !busy) onClose(); },
      }, h('section', { className: 'wl-modal wl-catmodal', role: 'dialog', 'aria-modal': 'true', 'aria-label': '文献分类管理' },
        h('header', { className: 'wl-modal-head' },
          h('div', { className: 'wl-modal-badges' },
            h('span', { className: 'wl-badge' }, '人工分类'),
            h('span', { className: 'wl-badge neutral' }, `${categories.length} 个在用分类`),
            unclassifiedCount ? h('span', { className: 'wl-badge neutral' }, `${formatNumber(unclassifiedCount)} 篇未分类`) : null),
          h('h2', null, '文献分类管理'),
          h('button', { type: 'button', className: 'wl-close', 'aria-label': '关闭分类管理', title: '关闭 (Esc)', onClick: onClose, disabled: !!busy }, h(CloseIcon, { size: 16 }))),
        h('div', { className: 'wl-modal-body' },
          h('p', { className: 'wl-cat-intro' }, '这里是知识库的分类覆盖层：可以新建自己的研究方向、改显示名、删除分类，并把受影响的文献移到未分类或合并到另一个分类。它不改原始 PDF、Markdown、向量索引，也不会重排磁盘文件夹；每篇文献原来的目录归类仍作为默认值保留。'),
          h('div', { className: 'wl-cat-summary' },
            h('span', null, '在用分类 ', h('strong', null, categories.length), ' 个'),
            h('span', null, '已归入分类 ', h('strong', null, formatNumber(categories.reduce((sum, item) => sum + Number(item.count || 0), 0))), ' 篇'),
            h('span', null, '未分类 ', h('strong', null, formatNumber(unclassifiedCount)), ' 篇')),
          h('form', { className: 'wl-cat-create', onSubmit: create },
            h('label', { htmlFor: 'wl-cat-new-name' }, '新建分类'),
            h('input', {
              id: 'wl-cat-new-name', className: 'wl-cat-input', value: newName, disabled: !!busy,
              'aria-label': '新分类名称', placeholder: '例如：06_反应材料与冲击引发', autoComplete: 'off',
              onChange: (event) => { setNewName(event.target.value); setError(''); setMessage(''); },
            }),
            h('button', { type: 'submit', className: 'wl-btn primary', disabled: !!busy || !newName.trim() },
              busy === 'create' ? h('span', { className: 'wl-spin' }) : h(PlusIcon, { size: 13 }), busy === 'create' ? '正在新建…' : '新建分类'),
            h('p', { className: 'wl-cat-hint' }, '名称 1–40 字；不能含斜杠 \ 或使用保留名；新分类不要以“数字_”开头，以免和已有目录混淆。')),
          error ? h('div', { className: 'wl-msg err', role: 'alert' }, `分类操作失败：${error}`) : null,
          message ? h('div', { className: 'wl-msg ok', role: 'status' }, message) : null,
          categories.length ? h('div', { className: 'wl-cat-list', 'aria-label': '分类列表' }, categories.map(row))
            : h('div', { className: 'wl-cat-empty' }, '还没有分类。可以在上方新建一个研究方向，再在文献详情里人工归类。'),
          h('p', { className: 'wl-cat-note' }, '提示：改名只改变知识库显示名，原目录的自动归类继续生效；删除分类是归档而不是物理删除。若以后重新导入新文件到已删除的原目录，它们不会自动回到已删除分类，可在文献详情中重新归类或新建分类。')),
        h('footer', { className: 'wl-modal-foot' },
          h('span', { className: 'wl-foot-hint' }, '可随时撤销单篇人工归类；分类与书目信息、原始资料分开保存。'),
          h('button', { type: 'button', className: 'wl-btn ghost', onClick: onClose, disabled: !!busy }, '关闭'))));
    }

    function DocumentModal({ id, onClose, collections = [], categories = [], onManaged, onMetadataUpdated }) {
      const [detail, setDetail] = useState(null);
      const [error, setError] = useState('');
      const [opening, setOpening] = useState(false);
      const [message, setMessage] = useState(null);
      const [manageOpen, setManageOpen] = useState(false);
      const [target, setTarget] = useState('');
      const [confirmDelete, setConfirmDelete] = useState(false);
      const [busy, setBusy] = useState('');
      const [manageError, setManageError] = useState('');
      const dialogRef = useRef(null);
      const manageButtonRef = useRef(null);
      const manageOpenRef = useRef(false);
      manageOpenRef.current = manageOpen;
      const backdropReadyAt = useRef(Date.now() + 500);
      // The parent refreshes runtime status every few seconds and rebuilds
      // `collections`. Keep the open document (and its scroll position) tied
      // only to the document id; read the latest props from this ref instead.
      const latestDialogProps = useRef({ collections, onClose });
      useEffect(() => { latestDialogProps.current = { collections, onClose }; });
      useEffect(() => {
        let live = true;
        setDetail(null); setError(''); setMessage(null);
        setManageOpen(false); setTarget(''); setConfirmDelete(false); setBusy(''); setManageError('');
        request(`/document?id=${encodeURIComponent(id)}`).then((data) => {
          if (!live) return;
          setDetail(data);
          const names = latestDialogProps.current.collections.map((item) => item.name).filter((name) => name && name !== data.collection);
          setTarget(names[0] || '');
        })
          .catch((err) => { if (live) setError(err.message || String(err)); });
        return () => { live = false; };
      }, [id]);
      useEffect(() => {
        const oldOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        const onKey = (event) => {
          if (event.key !== 'Escape') return;
          if (manageOpenRef.current) {
            event.preventDefault();
            event.stopPropagation();
            setManageOpen(false); setConfirmDelete(false); setManageError('');
            setTimeout(() => { try { manageButtonRef.current?.focus({ preventScroll: true }); } catch { /* optional */ } }, 0);
          } else latestDialogProps.current.onClose();
        };
        window.addEventListener('keydown', onKey);
        const timer = setTimeout(() => { try { dialogRef.current?.focus({ preventScroll: true }); } catch { /* optional */ } }, 0);
        return () => { clearTimeout(timer); document.body.style.overflow = oldOverflow; window.removeEventListener('keydown', onKey); };
      }, []);
      const closeManage = () => {
        setManageOpen(false); setConfirmDelete(false); setManageError('');
        setTimeout(() => { try { manageButtonRef.current?.focus({ preventScroll: true }); } catch { /* optional */ } }, 0);
      };
      const openOriginal = async () => {
        if (!detail || opening) return;
        setOpening(true); setMessage(null);
        try {
          const result = await request('/open', {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: detail.id }),
          });
          setMessage({ ok: true, text: `已交给系统默认应用打开：${result.opened || detail.title}` });
        } catch (err) { setMessage({ ok: false, text: err.message || String(err) }); }
        finally { setOpening(false); }
      };

      const otherCollections = collections.map((item) => item.name).filter((name) => name && name !== detail?.collection);
      const moveDocument = async () => {
        if (!detail || !target || busy) return;
        setBusy('move'); setManageError('');
        try {
          const result = await request('/move', {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: detail.id, target }),
          });
          if (typeof onManaged === 'function') onManaged(result, 'moved');
          else onClose();
        } catch (err) { setManageError(err.message || String(err)); }
        finally { setBusy(''); }
      };
      const deleteDocument = async () => {
        if (!detail || busy) return;
        setBusy('delete'); setManageError('');
        try {
          const result = await request('/delete', {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: detail.id }),
          });
          if (typeof onManaged === 'function') onManaged(result, 'deleted');
          else onClose();
        } catch (err) { setManageError(err.message || String(err)); setBusy(''); }
      };

      const toggleManage = () => {
        if (manageOpen) { closeManage(); return; }
        setConfirmDelete(false); setManageError(''); setManageOpen(true);
      };

      const managePanel = manageOpen && detail ? h('div', {
        id: 'wl-manage-inline', className: 'wl-manage-inline', role: 'group', 'aria-label': '文档管理', 'aria-busy': busy ? 'true' : 'false',
      },
        confirmDelete ? h('div', { className: 'wl-manage-confirm', role: 'group', 'aria-label': '确认删除' },
          h('span', { className: 'wl-manage-inline-warning' }, `确认从知识库删除《${detail.title}》并移除向量索引？原始文件保留。`),
          h('div', { className: 'wl-manage-confirm-actions' },
            h('button', { type: 'button', className: 'wl-btn danger-solid', onClick: deleteDocument, disabled: !!busy },
              busy === 'delete' ? h('span', { className: 'wl-spin' }) : h(TrashIcon, { size: 13 }),
              busy === 'delete' ? '正在删除…' : '确认删除'),
            h('button', { type: 'button', className: 'wl-btn ghost', onClick: () => { setConfirmDelete(false); setManageError(''); }, disabled: !!busy }, '取消')))
          : h(React.Fragment, null,
            otherCollections.length ? h(React.Fragment, null,
              h('select', { id: 'wl-move-target', className: 'wl-select', value: target, onChange: (event) => setTarget(event.target.value), 'aria-label': '移动到集合', disabled: !!busy },
                otherCollections.map((name) => h('option', { key: name, value: name }, name))),
              h('button', { type: 'button', className: 'wl-btn primary', onClick: moveDocument, disabled: !target || !!busy },
                busy === 'move' ? h('span', { className: 'wl-spin' }) : null,
                busy === 'move' ? '正在移动…' : '移动到该集合')) : null,
            h('button', { type: 'button', className: 'wl-btn danger', onClick: () => { setConfirmDelete(true); setManageError(''); }, disabled: !!busy, title: '从知识库删除该文献；原始文件保留', 'aria-label': '删除文献' },
              h(TrashIcon, { size: 13 }), '删除')),
        manageError ? h('div', { className: 'wl-msg err wl-manage-inline-error', role: 'alert' }, `管理失败：${manageError}`) : null) : null;

      const overlay = h('div', {
        className: 'wl-overlay', role: 'presentation',
        onMouseDown: (event) => { if (event.target === event.currentTarget && Date.now() >= backdropReadyAt.current) onClose(); },
      }, h('section', {
        ref: dialogRef, tabIndex: -1, className: 'wl-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': detail?.title || '文档详情',
        style: { outline: 'none' },
      },
      h('header', { className: 'wl-modal-head' },
        h('div', { className: 'wl-modal-badges' },
          detail ? [h('span', { key: 'collection', className: 'wl-badge' }, detail.collection),
            detail.domain ? h('span', { key: 'domain', className: 'wl-badge neutral' }, shortDomain(detail.domain)) : null,
            detail.ocr ? h('span', { key: 'ocr', className: 'wl-badge neutral' }, 'OCR 识别') : null] : null),
        h('h2', null, detail?.title || '正在读取文档详情…'),
        h('button', { type: 'button', className: 'wl-close', 'aria-label': '关闭详情', title: '关闭 (Esc)', onClick: onClose }, h(CloseIcon, { size: 16 }))),
      h('div', { className: 'wl-modal-body' },
        error ? h('div', { className: 'wl-msg err' }, `读取失败：${error}`) : null,
        !detail && !error ? h('div', { className: 'wl-status-page', style: { minHeight: '260px' } }, h('span', { className: 'wl-spin' }), '正在读取文档详情…') : null,
        detail ? [
          detail.abstract ? h('div', { key: 'abstract', className: `wl-callout${detail.abstractSource === 'source-abstract' ? '' : ' tone2'}` },
            h('div', { className: 'wl-callout-title' }, abstractLabel(detail.abstractSource)),
            h('p', null, detail.abstract)) : null,
          h(BibliographicEditor, {
            key: `biblio-${detail.id}`, detail,
            onSaved: (nextDetail, overview) => {
              if (nextDetail) setDetail(nextDetail);
              if (overview && typeof onMetadataUpdated === 'function') onMetadataUpdated(overview);
            },
          }),
          h(ClassificationEditor, {
            key: `classify-${detail.id}`, detail, categories,
            onChanged: (nextDetail, overview) => {
              if (nextDetail) setDetail(nextDetail);
              if (overview && typeof onMetadataUpdated === 'function') onMetadataUpdated(overview);
            },
          }),
          h('div', { key: 'meta', className: 'wl-detail-section' },
            h('h3', { className: 'wl-section-title' }, '文档信息'),
            h('div', { className: 'wl-meta-grid' },
              h('div', { className: 'wl-meta-item' }, h('span', { className: 'wl-meta-label' }, '所属集合'), h('span', { className: 'wl-meta-value' }, detail.collection)),
              h('div', { className: 'wl-meta-item' }, h('span', { className: 'wl-meta-label' }, '原始格式'), h('span', { className: 'wl-meta-value' }, detail.format || '—')),
              h('div', { className: 'wl-meta-item' }, h('span', { className: 'wl-meta-label' }, '页数'), h('span', { className: 'wl-meta-value' }, detail.pages ? `${detail.pages} 页` : '—')),
              h('div', { className: 'wl-meta-item' }, h('span', { className: 'wl-meta-label' }, '字符数'), h('span', { className: 'wl-meta-value' }, formatNumber(detail.chars))),
              h('div', { className: 'wl-meta-item' }, h('span', { className: 'wl-meta-label' }, '向量分块'), h('span', { className: 'wl-meta-value' }, detail.indexed ? `${formatNumber(detail.chunks)} 块 · 已索引` : '尚未索引')),
              h('div', { className: 'wl-meta-item' }, h('span', { className: 'wl-meta-label' }, '文档更新'), h('span', { className: 'wl-meta-value' }, formatDate(detail.updatedAt))),
              h('div', { className: 'wl-meta-item' }, h('span', { className: 'wl-meta-label' }, '原始文件'), h('span', { className: 'wl-meta-value' }, detail.sourcePath ? '已记录，可打开' : '旧库未记录')),
              h('div', { className: 'wl-meta-item' }, h('span', { className: 'wl-meta-label' }, '标签'), h('span', { className: 'wl-meta-value' }, keywordTags(detail).join(' · ') || '—'))),
            h('div', { className: 'wl-detail-section' }, h('h3', { className: 'wl-section-title' }, '原始文件位置'),
              h('div', { className: 'wl-path' }, detail.sourcePath || '该文档由 Markdown 直接维护或来自早期整理，没有可打开的原始文件路径。'))),
          h('div', { key: 'body', className: 'wl-detail-section' },
            h('h3', { className: 'wl-section-title' }, detail.truncated ? `正文预览（前 ${formatNumber(detail.previewChars)} 字符）` : '正文预览'),
            h('pre', { className: 'wl-excerpt' }, detail.text || '（空文档）'),
            detail.truncated ? h('p', { className: 'wl-excerpt-note' }, `已省略后续内容；完整正文共 ${formatNumber(detail.chars)} 字符，可在原始文件中阅读。`) : null),
          message ? h('div', { key: 'msg', className: `wl-msg ${message.ok ? 'ok' : 'err'}`, style: { marginTop: 15 } }, message.text) : null,
        ] : null),
      h('footer', { className: 'wl-modal-foot' },
        h('div', { className: 'wl-foot-manage' },
          h('button', {
            ref: manageButtonRef, type: 'button', className: 'wl-btn ghost wl-manage-trigger', disabled: !detail,
            'aria-expanded': manageOpen ? 'true' : 'false', 'aria-controls': 'wl-manage-inline',
            title: '移动到其他集合或删除该文献；原始文件保留', onClick: toggleManage,
          }, '管理', h(ChevronRightIcon, { size: 14, className: 'wl-manage-caret', 'aria-hidden': 'true' })),
          managePanel),
        h('div', { className: 'wl-foot-actions' },
          h('button', { type: 'button', className: 'wl-btn primary', disabled: !detail?.sourcePath || opening, onClick: openOriginal, title: detail?.sourcePath ? detail.sourcePath : '没有原始文件路径' },
            opening ? h('span', { className: 'wl-spin' }) : h(ExternalIcon, { size: 15 }),
            opening ? '正在打开…' : '打开原始文件')))));
      return overlay;
    }

    function ImportDialog({ collections = [], onClose, onStart }) {
      const names = collections.map((item) => item.name).filter(Boolean);
      const initialChoice = names.includes('文献') ? '文献' : names[0] || '__new__';
      const [mode, setMode] = useState('files');
      const [chosen, setChosen] = useState(initialChoice);
      const [newCollection, setNewCollection] = useState('');
      const [paths, setPaths] = useState([]);
      const [picking, setPicking] = useState(false);
      const [starting, setStarting] = useState(false);
      const [error, setError] = useState('');
      const dialogRef = useRef(null);
      const busy = picking || starting;
      const collectionName = chosen === '__new__' ? newCollection.trim() : chosen;
      const collectionValid = !!collectionName && collectionName !== 'all' && collectionName.length <= 40
        && !/[\\/:*?"<>|]/.test(collectionName) && !collectionName.includes('..');

      useEffect(() => {
        const oldOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        const onKey = (event) => { if (event.key === 'Escape' && !busy) onClose(); };
        window.addEventListener('keydown', onKey);
        const timer = setTimeout(() => { try { dialogRef.current?.focus({ preventScroll: true }); } catch { /* optional */ } }, 0);
        return () => { clearTimeout(timer); document.body.style.overflow = oldOverflow; window.removeEventListener('keydown', onKey); };
      }, [onClose, busy]);

      const choosePaths = async () => {
        if (busy) return;
        setPicking(true); setError('');
        try {
          const result = await request('/pick', {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode }),
          });
          if (Array.isArray(result.paths) && result.paths.length) setPaths(result.paths);
        } catch (err) { setError(err.message || String(err)); }
        finally { setPicking(false); }
      };
      const start = async () => {
        if (busy || paths.length === 0) return;
        if (!collectionValid) { setError('请输入有效的集合名称（不能包含 \\ / : * ? " < > |，最多 40 字）。'); return; }
        setStarting(true); setError('');
        try {
          await onStart({ paths, collection: collectionName });
        } catch (err) { setError(err.message || String(err)); }
        finally { setStarting(false); }
      };

      return h('div', {
        className: 'wl-overlay', role: 'presentation',
        onMouseDown: (event) => { if (event.target === event.currentTarget && !busy) onClose(); },
      }, h('section', {
        ref: dialogRef, tabIndex: -1, className: 'wl-modal wl-import', role: 'dialog', 'aria-modal': 'true', 'aria-label': '新增知识',
        style: { outline: 'none' },
      },
      h('header', { className: 'wl-modal-head' },
        h('div', { className: 'wl-modal-badges' }, h('span', { className: 'wl-badge' }, '新增知识')),
        h('h2', null, '本地文件加入知识库'),
        h('button', { type: 'button', className: 'wl-close', 'aria-label': '关闭新增知识', title: busy ? '正在准备，请稍候' : '关闭 (Esc)', disabled: busy, onClick: onClose }, h(CloseIcon, { size: 16 }))),
      h('div', { className: 'wl-modal-body' },
        h('p', { className: 'wl-import-intro' }, '选择本地文件或整个文件夹'),
        h('div', null,
          h('div', { className: 'wl-import-section' },
            h('span', { className: 'wl-import-label' }, '1. 选择文件来源'),
            h('div', { className: 'wl-mode-row', role: 'group', 'aria-label': '文件来源类型' },
              h('button', { type: 'button', 'aria-pressed': mode === 'files', disabled: busy, className: `wl-mode-btn${mode === 'files' ? ' active' : ''}`, onClick: () => { setMode('files'); setPaths([]); } }, '选择文件', h('small', null, '可一次选择多篇文件')),
              h('button', { type: 'button', 'aria-pressed': mode === 'folder', disabled: busy, className: `wl-mode-btn${mode === 'folder' ? ' active' : ''}`, onClick: () => { setMode('folder'); setPaths([]); } }, '选择文件夹', h('small', null, '递归处理文件夹内的全部文件'))),
            h('div', { className: 'wl-import-pickrow' },
              h('button', { type: 'button', className: 'wl-btn primary', disabled: busy, onClick: choosePaths },
                picking ? h('span', { className: 'wl-spin' }) : h(FolderIcon, { size: 15 }),
                picking ? '正在等待选择…' : mode === 'files' ? '选择文件…' : '选择文件夹…'),
              h('span', { className: 'wl-import-count' }, paths.length ? (mode === 'files' ? `已选择 ${paths.length} 个文件` : '已选择 1 个文件夹') : '可以多选文件，也可以选择一个文件夹')),
            paths.length ? h('div', { className: 'wl-pick-list' }, paths.map((file, index) => h('div', { key: index }, file))) : null),
          h('div', { className: 'wl-import-section' },
            h('label', { className: 'wl-import-label', htmlFor: 'wl-import-collection' }, '2. 选择要加入的集合'),
            h('div', { className: 'wl-import-grid' },
              h('select', { id: 'wl-import-collection', className: 'wl-select wl-import-collection', value: chosen, onChange: (event) => setChosen(event.target.value), disabled: busy },
                names.map((name) => h('option', { key: name, value: name }, name)), h('option', { value: '__new__' }, '＋ 新建集合…')),
              chosen === '__new__' ? h('input', {
                className: 'wl-import-input', value: newCollection, placeholder: '输入新集合名称（最多 40 字）', 'aria-label': '新集合名称',
                maxLength: 40, disabled: busy, onChange: (event) => setNewCollection(event.target.value),
              }) : null)),
          h('div', { className: 'wl-import-section' },
            h('p', { className: 'wl-manage-note', style: { marginBottom: 0 } }, '默认会自动跳过与原知识库内容完全相同的文件；同名的不同文件不会被静默覆盖。提交后弹窗会自动关闭，任务在后台继续，你可以继续使用 DSH。完成时页面会自动刷新当前列表。')),
          error ? h('div', { className: 'wl-msg err', role: 'alert', style: { marginTop: 15 } }, error) : null,
          h('div', { className: 'wl-import-actions' },
            h('button', { type: 'button', className: 'wl-btn ghost', disabled: busy, onClick: onClose }, '取消'),
            h('button', { type: 'button', className: 'wl-btn primary', disabled: busy || paths.length === 0 || !collectionValid, onClick: start },
              starting ? h('span', { className: 'wl-spin' }) : h(PlusIcon, { size: 15 }), starting ? '正在开始…' : '开始后台处理'))))));
    }

    function EvidenceDetails({ evidence, context, match, supporting }) {
      if (!evidence || typeof evidence.text !== 'string') return null;
      const stop = (event) => event.stopPropagation();
      const adjacent = Array.isArray(context)
        ? context.filter((item) => item && typeof item.text === 'string' && item.chunk_index !== evidence.chunk_index)
        : [];
      const supplements = Array.isArray(supporting)
        ? supporting.filter((item) => item && typeof item.text === 'string')
        : [];
      const matched = match && match.schema === 'workspace-evidence-match-v1' && match.status === 'matched'
        && Number.isInteger(match.start_char) && Number.isInteger(match.end_char) && match.end_char > match.start_char
        ? match : null;
      const paintEvidence = (text, isMatch) => {
        if (!isMatch) return text;
        const start = Math.max(0, Math.min(text.length, matched.start_char));
        const end = Math.max(start, Math.min(text.length, matched.end_char));
        if (start === end) return text;
        return h(React.Fragment, null,
          text.slice(0, start),
          h('mark', {
            className: 'wl-evidence-hit', 'data-start-line': matched.start_line, 'data-end-line': matched.end_line,
            style: {
              background: 'color-mix(in srgb, var(--wl-accent) 27%, transparent)', color: 'inherit',
              padding: '1px 2px', margin: '0 -1px', borderRadius: 3,
              boxShadow: 'inset 0 -2px 0 color-mix(in srgb, var(--wl-accent) 65%, transparent)',
            },
          }, text.slice(start, end)), text.slice(end));
      };
      const matchHint = matched
        ? ` · 最匹配句段已高亮（第 ${matched.start_line}–${matched.end_line} 行，词项覆盖 ${Math.round(matched.coverage * 100)}%${matched.numeric_consistent === false ? '，数字未对齐' : ''}）`
        : '';
      const primaryMatched = matched && matched.source === 'primary';
      const label = { fontSize: 11, fontWeight: 600, color: 'var(--wl-muted)', margin: '10px 0 4px' };
      return h('div', { className: 'wl-evidence', onClick: stop, onKeyDown: stop, style: { marginTop: 8, borderTop: '1px solid color-mix(in srgb, var(--wl-line) 70%, transparent)', paddingTop: 6 } },
        h('details', null,
          h('summary', { style: { cursor: 'pointer', color: 'var(--wl-accent)', fontSize: 12 } }, `核验证据 · 第 ${evidence.start_line}–${evidence.end_line} 行 · 完整片段 ${evidence.text.length} 字${supplements.length ? ` · 同文档补充 ${supplements.length} 片` : ''}${adjacent.length ? ` · 相邻上下文 ${adjacent.length} 片` : ''}${matchHint}`),
          h('div', { className: 'wl-evidence-caveat', role: 'note' }, '检索词项与相似度只用于筛查和定位原文，不是语义蕴含或事实成立的证明；请结合原文判断。'),
          primaryMatched ? h('div', { className: 'wl-evidence-match-note', style: { ...label, color: 'var(--wl-accent)', fontWeight: 500 } }, `匹配原文 · 第 ${matched.start_line}–${matched.end_line} 行 · ${matched.matched_terms.slice(0, 8).join('、')}`) : null,
          h('pre', { style: { whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontFamily: 'inherit', fontSize: 12, lineHeight: 1.65, margin: '8px 0 4px', padding: '10px 12px', borderRadius: 8, background: 'var(--wl-bg)', maxHeight: 320, overflow: 'auto' } }, paintEvidence(evidence.text, primaryMatched)),
          adjacent.map((item, index) => h('div', { key: `${item.chunk_index}-${index}` },
            h('div', { style: label }, `相邻上下文 ${index + 1} · 第 ${item.start_line}–${item.end_line} 行 · ${item.text.length} 字${matched && matched.source === 'context' && item.chunk_index === matched.chunk_index ? ' · 最匹配句段' : ''}`),
            h('pre', { style: { whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontFamily: 'inherit', fontSize: 12, lineHeight: 1.65, margin: '0 0 4px', padding: '10px 12px', borderRadius: 8, background: 'var(--wl-bg)', maxHeight: 240, overflow: 'auto' } }, paintEvidence(item.text, matched && matched.source === 'context' && item.chunk_index === matched.chunk_index)))),
          supplements.map((item, index) => {
            const isSupportMatch = matched && matched.source === 'supporting' && item.chunk_index === matched.chunk_index;
            return h('div', { key: `support-${item.chunk_index}-${index}`, 'data-supporting-rank': item.supporting_rank },
              h('div', { style: label }, `同文档补充证据 ${index + 1} · 第 ${item.start_line}–${item.end_line} 行 · ${item.text.length} 字 · 相似分 ${item.supporting_score}${isSupportMatch ? ' · 最匹配句段' : ''}`),
              h('pre', { style: { whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontFamily: 'inherit', fontSize: 12, lineHeight: 1.65, margin: '0 0 4px', padding: '10px 12px', borderRadius: 8, background: 'var(--wl-bg)', maxHeight: 240, overflow: 'auto' } }, paintEvidence(item.text, isSupportMatch)));
          }),
          h('div', { style: { fontSize: 11, color: 'var(--wl-muted)', overflowWrap: 'anywhere' } }, `文档 ${String(evidence.source_sha256 || '').slice(0, 12)}… · 片段 ${String(evidence.chunk_sha256 || '').slice(0, 12)}… · ${evidence.truncated ? '片段有截断' : '完整未截断'}`)));
    }

    function bibliographicSummary(doc) {
      const authors = Array.isArray(doc?.authors) ? doc.authors.filter(Boolean) : [];
      const parts = [];
      if (authors.length) parts.push(authors.join('；'));
      if (doc?.year) parts.push(String(doc.year));
      if (doc?.doi) parts.push(`DOI ${doc.doi}`);
      if (!parts.length) return null;
      return h('div', { className: 'wl-doc-authors', title: parts.join(' · ') },
        parts.map((part, index) => h(React.Fragment, { key: `${index}-${part}` }, index ? h('span', { className: 'wl-biblio-sep' }, '·') : null, part)));
    }

    function classificationBadge(doc) {
      const classification = doc?.classification;
      if (!classification) return null;
      const auto = classification.auto;
      if (classification.origin === 'auto' && auto?.status === 'accepted' && !auto?.dismissed) {
        return h('span', {
          className: 'wl-badge auto wl-auto-badge',
          title: `${(Array.isArray(auto.reasons) ? auto.reasons : []).join(' ')} 点击卡片可在文献详情中核对、改选或撤销。`,
        }, '自动归类 · 待核对');
      }
      if (classification.origin === 'none' && auto?.status === 'abstained' && !auto?.dismissed && auto.suggestedCategoryId) {
        const candidate = Array.isArray(auto.top)
          ? auto.top.find((item) => item && item.categoryId === auto.suggestedCategoryId) : null;
        const rawName = auto.suggestedCategoryName || candidate?.name || auto.suggestedCategoryId;
        const name = String(rawName).replace(/^\d+_/, '');
        return h('span', {
          className: 'wl-badge neutral wl-auto-badge',
          title: `${(Array.isArray(auto.reasons) ? auto.reasons : []).join(' ')} 仅为本地识别建议，尚未作为确定分类显示；打开详情可人工确认。`,
        }, `建议：${name} · 待确认`);
      }
      return null;
    }

    function ListRow({ doc, openingId, onOpen, onOpenSource, onTag, onCollection, terms = [], minimal = false }) {
      if (minimal) {
        return h('article', {
          className: 'wl-row wl-row-minimal', tabIndex: 0, role: 'button', 'aria-label': `查看文档详情：${doc.title}`,
          onClick: () => onOpen(doc.id),
          onKeyDown: (event) => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); onOpen(doc.id); } },
        },
        h('h3', { className: 'wl-row-title', title: doc.title }, renderHighlightedText(doc.title, terms)),
        h('div', { className: 'wl-row-side' },
          doc.hasSource ? h('button', {
            type: 'button', className: 'wl-arrow', title: '打开原始文件', 'aria-label': `打开原始文件：${doc.title}`,
            disabled: openingId === doc.id,
            onClick: (event) => { event.stopPropagation(); onOpenSource(doc); },
          }, h(ExternalIcon, { size: 14 })) : null));
      }
      const tags = keywordTags(doc, 5);
      const domainText = doc.domain ? shortDomain(doc.domain) : doc.collection;
      const abstract = doc.abstract || '该文档暂无摘要节录，点击可查看正文预览。';
      return h('article', {
        className: 'wl-row', tabIndex: 0, role: 'button', 'aria-label': `查看文档详情：${doc.title}`,
        onClick: () => onOpen(doc.id),
        onKeyDown: (event) => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); onOpen(doc.id); } },
      },
      h('div', { className: 'wl-row-main' },
        h('div', { className: 'wl-row-top' },
          h('button', {
            type: 'button', className: 'wl-badge wl-badge-btn',
            title: `点击查看标签「${domainText}」的全部文档`, 'aria-label': `搜索相同标签的文档：${domainText}`,
            onClick: (event) => { event.stopPropagation(); onTag(doc); },
          }, domainText),
          h('button', {
            type: 'button', className: 'wl-badge neutral wl-badge-btn',
            title: `点击查看集合「${doc.collection}」的全部文档`, 'aria-label': `搜索相同集合的文档：${doc.collection}`,
            onClick: (event) => { event.stopPropagation(); onCollection(doc.collection); },
          }, doc.collection),
          classificationBadge(doc),
          tags.length ? h('div', { className: 'wl-row-tags', role: 'list', 'aria-label': '文档标签' }, tags.map((tag) => h('span', { key: tag, className: 'wl-tag', role: 'listitem' }, tag))) : null,
          h(MatchKindBadge, { kind: doc._match_kind })),
        h('h3', { className: 'wl-row-title' }, renderHighlightedText(doc.title, terms)),
        bibliographicSummary(doc),
        h('p', { className: 'wl-row-abstract', title: abstract }, renderHighlightedText(abstract, terms)),
        h(EvidenceDetails, { evidence: doc.evidence, context: doc.evidence_context, match: doc.evidence_match, supporting: doc.supporting_evidence })),
      h('div', { className: 'wl-row-side' },
        h('span', { className: 'wl-row-meta' },
          doc.format || 'Markdown',
          doc.pages ? h(React.Fragment, null, h('span', { className: 'wl-sep' }, '·'), `${doc.pages} 页`) : null,
          h('span', { className: 'wl-sep' }, '·'), formatTime(doc.updatedAt),
          doc.ocr && !String(doc.format || '').includes('OCR') ? h(React.Fragment, null, h('span', { className: 'wl-sep' }, '·'), 'OCR') : null),
        doc.hasSource ? h('button', {
          type: 'button', className: 'wl-arrow', title: '打开原始文件', 'aria-label': `打开原始文件：${doc.title}`,
          disabled: openingId === doc.id,
          onClick: (event) => { event.stopPropagation(); onOpenSource(doc); },
        }, h(ExternalIcon, { size: 14 })) : null));
    }

    function ImportTaskDock({ job, open, notice = '', refresh = 'idle', refreshError = '', remoteSearch = false, onToggle, onCollapse, onDismiss, onView, onViewQuality, onRetry }) {
      if (!job) return null;
      const running = job.state === 'running';
      const outcome = importOutcome(job);
      const refreshFailed = !running && refresh === 'error';
      const visualOutcome = refreshFailed ? 'warning' : outcome;
      const parts = importSummaryParts(job);
      const progress = importProgress(job);
      const totals = job.totals;
      const current = job.current;
      const problemItems = (job.items || []).filter((item) => item.action === 'failed' || item.action === 'conflict').slice(-8);
      const quality = job.quality || null;
      const newRisks = Array.isArray(quality?.newRisks) ? quality.newRisks : [];
      const newRiskCount = Number(quality?.newRiskDocuments || 0);
      const riskReasonText = (risk) => (risk.reasons || []).map((reason) => `${reason.label || reason.id} ${formatNumber(reason.count)} 处`).join('、');
      const title = running
        ? (job.phase === 'scanning' ? '后台处理中 · 正在核对质量账本' : job.phase === 'classifying' ? '后台处理中 · 正在本地识别分类' : job.phase === 'indexing' ? '后台处理中 · 正在更新语义索引' : '后台处理中')
        : outcome === 'done' ? '后台任务完成'
          : outcome === 'warning' ? '后台任务完成，请留意提示'
            : job.state === 'interrupted' ? '后台任务状态已丢失' : '后台任务未完成';
      const sub = running
        ? (job.phase === 'scanning' ? '文献和索引已写入，正在核对全库质量账本并标出本次新增的需复核风险。' : job.phase === 'classifying' ? '文献和索引已写入，正在用作者关键词与全文内容向量识别分类；只自动采用两条信号都够确定的结果。' : job.phase === 'indexing' ? '文献已写入知识库，正在建立本地语义索引。' : job.phase === 'preparing' ? (job.message || '正在准备本地处理环境…') : '可继续浏览、搜索或切换页面；收起卡片不会取消任务。')
        : (job.message || '处理结束');
      const pillLabel = running
        ? (notice ? '后台处理中 · 进度暂不可用，重试中' : current ? `后台处理中 · ${current.index}/${current.total}` : job.phase === 'scanning' ? '后台处理中 · 正在核对质量账本' : job.phase === 'classifying' ? '后台处理中 · 正在本地识别分类' : job.phase === 'indexing' ? '后台处理中 · 正在更新语义索引' : '后台处理中 · 正在准备')
        : refresh === 'refreshing' ? '后台完成 · 正在更新当前列表'
          : refreshFailed ? '后台完成 · 当前列表刷新失败'
        : outcome === 'done' ? `后台完成 · ${parts.slice(0, 2).join(' · ') || '目录已更新'}`
          : outcome === 'warning' ? `后台完成，请留意提示${parts.length ? ` · ${parts[0]}` : ''}`
            : title;
      const statusIcon = running ? h('span', { className: 'wl-spin' })
        : h('span', { className: `wl-task-status-icon ${visualOutcome}` }, h(visualOutcome === 'done' ? CheckIcon : visualOutcome === 'warning' ? InfoIcon : CloseIcon, { size: 15 }));
      const canView = !running && outcome !== 'error' && refresh === 'done' && Number(totals?.imported || 0) + Number(totals?.updated || 0) > 0 && Boolean(job.collection);
      const hint = running ? ''
        : refresh === 'done' && outcome === 'done' ? (remoteSearch
          ? '目录已刷新；当前语义/混合检索结果未重新运行，可重新检索查看新增，搜索与筛选保持不变。'
          : '当前列表已自动更新，你的搜索与筛选保持不变。')
          : refresh === 'error' ? '' : outcome === 'warning' ? '部分条目需要处理；已写入的文件仍可查看。' : '';
      const pill = h('button', {
          type: 'button', className: `wl-taskpill${refreshFailed ? ' attention' : ''}`, 'aria-expanded': open ? 'true' : 'false', 'aria-controls': open ? 'wl-taskpanel' : undefined,
          onClick: onToggle, title: open ? '收起任务卡片' : '展开任务卡片',
        },
        running ? h('span', { className: 'wl-spin' }) : statusIcon,
        h('span', { className: 'wl-task-pill-label' }, pillLabel),
        // A dock anchored at the bottom opens upward (up arrow) and collapses downward (down arrow).
        h(ChevronDownIcon, { size: 15, className: 'wl-task-pill-chevron', style: { transform: open ? 'rotate(0deg)' : 'rotate(180deg)' } }));
      const panel = open ? h('section', { id: 'wl-taskpanel', className: 'wl-taskpanel', role: 'status', 'aria-live': 'polite' },
          h('div', { className: 'wl-task-head' },
            running ? h('span', { className: 'wl-task-status-icon' }, h('span', { className: 'wl-spin' })) : statusIcon,
            h('div', { className: 'wl-task-heading' },
              h('strong', { className: 'wl-task-title' }, title),
              h('div', { className: 'wl-task-sub' }, sub)),
            h('button', {
              type: 'button', className: 'wl-task-x', 'aria-label': running ? '收起后台任务' : '关闭后台任务提示',
              title: running ? '收起任务卡片' : refresh === 'refreshing' ? '关闭提示（列表仍在后台更新）' : '关闭任务提示',
              onClick: running ? onCollapse : onDismiss,
            }, h(CloseIcon, { size: 15 }))),
          h('div', {
            className: `wl-taskbar ${running ? '' : outcome}`.trim(), role: 'progressbar', 'aria-label': '后台任务进度',
            'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': progress,
          }, h('i', { style: { width: `${progress}%` } })),
          h('div', { className: 'wl-taskbody' },
            running && current ? h('div', { className: 'wl-task-current' }, h('strong', null, `${current.index}/${current.total}`), ` ${current.name}`) : null,
            totals ? h('div', { className: 'wl-import-totals' },
              h('span', null, '新增 ', h('strong', null, formatNumber(totals.imported)), ' 篇'),
              h('span', null, '更新 ', h('strong', null, formatNumber(totals.updated)), ' 篇'),
              h('span', null, '重复跳过 ', h('strong', null, formatNumber(totals.duplicates)), ' 篇'),
              h('span', null, '未变化 ', h('strong', null, formatNumber(totals.unchanged)), ' 篇'),
              Number(totals.conflicts) ? h('span', null, '冲突 ', h('strong', null, formatNumber(totals.conflicts)), ' 篇') : null,
              Number(totals.failed) ? h('span', null, '失败 ', h('strong', null, formatNumber(totals.failed)), ' 项') : null) : null,
            job.embeddingError ? h('div', { className: 'wl-task-msg err' }, h('strong', null, '语义索引未更新'), `文件已写入，但语义索引更新失败：${job.embeddingError}。关键词检索仍可使用；可稍后补建索引。`) : null,
            job.classificationError ? h('div', { className: 'wl-task-msg warn' }, h('strong', null, '自动分类暂未完成'), `文献与索引已保存，但本地自动分类没有完成：${job.classificationError}。这不影响原文和检索，可稍后在知识库顶部重新识别，或手工归类。`) : null,
            job.qualityError ? h('div', { className: 'wl-task-msg warn' }, h('strong', null, '质量账本暂未更新'), `文献与索引已保存，但本次导入后的质量扫描没有完成：${job.qualityError}。这不影响原文和检索；可稍后打开质量账本点“重新扫描”。`) : null,
            quality ? h('div', { className: `wl-import-quality${newRiskCount > 0 ? ' review' : ''}` },
              h('div', { className: 'wl-import-quality-head' },
                h('strong', null, newRiskCount > 0 ? `本次导入新增 ${formatNumber(newRiskCount)} 篇需复核` : '本次导入未新增需复核风险'),
                h('span', null, `质量账本需复核 ${formatNumber(quality.reviewDocuments || 0)} 篇 · 仅提示 ${formatNumber(quality.noticeDocuments || 0)} 篇`)),
              newRiskCount > 0 ? h('div', { className: 'wl-import-quality-note' }, '与导入前的质量账本相比，本次新进入“需人工复核”的文档。这是文本层提示，不代表内容对错。') : null,
              newRisks.length ? h('ul', { className: 'wl-import-risk-list' }, newRisks.slice(0, 5).map((risk) => h('li', { key: risk.rel },
                h('strong', null, risk.title || risk.rel),
                h('span', { className: 'wl-import-risk-reasons' }, riskReasonText(risk)),
                h('small', null, risk.rel)))) : null,
              newRiskCount > newRisks.length ? h('div', { className: 'wl-import-quality-note' }, `任务卡片只列出前 ${newRisks.length} 篇；还有 ${formatNumber(newRiskCount - newRisks.length)} 篇请在质量账本中查看。`) : null,
              Number(quality.priorRiskDocuments || 0) > 0 ? h('div', { className: 'wl-import-quality-note' }, `另有 ${formatNumber(quality.priorRiskDocuments)} 篇本次更新文档在导入前就已被标记需复核，不属于本次新增。`) : null,
              newRiskCount > 0 && typeof onViewQuality === 'function' ? h('div', { className: 'wl-task-actions' },
                h('button', { type: 'button', className: 'wl-btn primary', onClick: onViewQuality }, '查看新增风险')) : null) : null,
            job.ocrError ? h('div', { className: 'wl-task-msg warn' }, h('strong', null, 'OCR 服务预加载失败'), `普通文字型文件仍可处理。${job.ocrError}`) : null,
            job.error ? h('div', { className: 'wl-task-msg err', role: 'alert' }, h('strong', null, '任务提示'), job.error) : null,
            notice ? h('div', { className: 'wl-task-msg warn', role: 'status' }, notice) : null,
            refresh === 'error' ? h('div', { className: 'wl-task-msg err', role: 'alert' }, h('strong', null, '当前列表自动刷新失败'), `${refreshError || '未知错误'}。文件已保存在本地知识库中；请点“重试刷新”更新列表，或关闭提示后重新打开知识库。`) : null,
            problemItems.length ? h('div', { className: 'wl-task-msg err' },
              h('strong', null, '需要关注的条目'),
              problemItems.map((item, index) => h('div', { key: index }, `${item.source || ''}${item.reason ? `：${item.reason}` : ''}`))) : null,
            totals?.duplicates ? h('div', { className: 'wl-task-msg' }, '内容完全相同的文件已跳过，不会在知识库中生成重复文档。') : null,
            h('div', { className: 'wl-task-actions' },
              hint ? h('span', { className: 'wl-task-hint' }, hint) : (!running && refresh === 'error') ? h('span', { className: 'wl-task-hint' }, '这次不会自动重试刷新。') : null,
              running ? h('button', { type: 'button', className: 'wl-btn ghost', onClick: onCollapse }, '收起')
                : h(React.Fragment, null,
                  canView ? h('button', { type: 'button', className: 'wl-btn primary', onClick: () => onView(job) }, '查看新增') : null,
                  refresh === 'refreshing' ? h('button', { type: 'button', className: 'wl-btn primary', disabled: true }, h('span', { className: 'wl-spin' }), '正在更新知识库…') : null,
                  refresh === 'error' ? h('button', { type: 'button', className: 'wl-btn primary', onClick: onRetry }, '重试刷新') : null,
                  h('button', { type: 'button', className: 'wl-btn ghost', title: refresh === 'refreshing' ? '关闭提示（列表仍在后台更新）' : '关闭任务提示', onClick: onDismiss }, '关闭'))))) : null;
      return h('div', { className: `wl-taskdock${open ? ' expanded' : ' collapsed'}`, role: 'region', 'aria-label': '后台导入任务' },
        pill, panel);
    }

    function qualityProgress(job) {
      if (job?.status === 'done') return 100;
      const value = Number(job?.progress);
      return Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value))) : 0;
    }
    function qualityKindLabel(job) {
      return job?.kind === 'rollback' ? '回滚'
        : job?.kind === 'ocr_retry_all' ? '全部 OCR 重试'
          : job?.kind === 'ocr_retry' ? 'OCR 重试' : '规范化';
    }
    function qualityPhaseLabel(job) {
      const word = qualityKindLabel(job);
      switch (job?.phase) {
        case 'preparing': return job?.kind === 'ocr_retry_all' ? '正在准备全部重新 OCR' : job?.kind === 'ocr_retry' ? '正在准备重新 OCR' : `正在准备${word}`;
        case 'starting_ocr': return '正在启动本地 OCR 服务';
        case 'ocr': return '正在重新 OCR 识别文档';
        case 'backing_up': return '正在备份待修改文档';
        case 'writing': return '正在写入规范化结果';
        case 'restoring': return '正在恢复备份文档';
        case 'embedding': return '正在更新语义索引';
        case 'cache': return '正在重建浏览缓存';
        case 'scanning': return '正在重新核对一致性';
        default: return `正在${word}`;
      }
    }
    function QualityTaskDock({ job, open, refresh = 'idle', refreshError = '', onToggle, onCollapse, onDismiss, onView, onRetry }) {
      if (!job) return null;
      const running = job.status === 'running';
      const failed = job.status === 'error' || job.status === 'interrupted';
      const kindLabel = qualityKindLabel(job);
      const progress = qualityProgress(job);
      const phaseLabel = qualityPhaseLabel(job);
      const refreshFailed = !running && !failed && refresh === 'error';
      const outcome = running ? 'running' : failed ? 'error' : refreshFailed ? 'warning' : 'done';
      const title = running
        ? `后台处理中 · ${phaseLabel}`
        : failed ? `后台${kindLabel}未完成`
          : refreshFailed ? `后台${kindLabel}完成，但当前列表刷新失败` : `后台${kindLabel}完成`;
      const sub = running
        ? '可继续浏览、搜索或切换页面；收起或关闭本卡片都不会取消任务。'
        : (job.message || (job.kind === 'rollback' ? '回滚结束' : '规范化结束'));
      const current = String(job.message || phaseLabel).trim();
      const doneCount = job.kind === 'rollback' ? job.restoredDocuments : job.changedDocuments;
      const batch = job.kind === 'ocr_retry_all';
      const ocrDone = Number(job.ocrProcessed ?? job.processed ?? 0);
      const ocrTotal = Number(job.ocrTotal ?? job.total ?? 0);
      const embedSettled = Number(job.embedDone || 0) + Number(job.embedFailed || 0);
      const embedTotal = Number(job.embedTotal || 0);
      const embedFailedCount = Number(job.embedFailed || 0);
      const embedPendingCount = Number(job.embedPending || 0);
      let pillLabel;
      if (running) {
        if (batch && job.phase === 'embedding' && embedTotal > 0) {
          pillLabel = `后台${kindLabel}中 · 嵌入 ${embedSettled}/${embedTotal}`;
        } else {
          pillLabel = job.total > 0 && job.processed > 0 ? `后台${kindLabel}中 · ${job.processed}/${job.total}` : `后台${kindLabel}中 · ${progress}%`;
        }
      } else if (refresh === 'refreshing') {
        pillLabel = `后台${kindLabel}完成 · 正在更新当前列表`;
      } else if (refreshFailed) {
        pillLabel = `后台${kindLabel}完成 · 当前列表刷新失败`;
      } else {
        pillLabel = `${title}${doneCount ? ` · ${formatNumber(doneCount)} 篇` : ''}`;
      }
      const statusIcon = running ? h('span', { className: 'wl-spin' })
        : h('span', { className: `wl-task-status-icon ${failed ? 'error' : refreshFailed ? 'warning' : 'done'}` }, h(failed ? CloseIcon : refreshFailed ? InfoIcon : CheckIcon, { size: 15 }));
      let summary;
      if (job.kind === 'rollback') {
        summary = `已回滚最近一次规范化，恢复 ${formatNumber(job.restoredDocuments || 0)} 篇文档的原字节。`;
      } else if (job.kind === 'ocr_retry_all') {
        summary = job.message || `全部重新 OCR 完成，${formatNumber(job.changedDocuments || 0)} 篇文档已重新写入。`;
      } else if (job.kind === 'ocr_retry') {
        const retry = job.result || {};
        summary = Number(job.changedDocuments || 0) > 0
          ? `OCR 重试完成，${formatNumber(job.changedDocuments)} 篇文档已重新写入。`
          : Number(retry.duplicates || 0) > 0
            ? 'OCR 重试完成：识别文本与已有文档相同，未新增重复文档。'
            : Number(retry.blocked || 0) > 0
              ? 'OCR 重试完成，但文本仍未通过质量预检，保留在待审导入。'
              : 'OCR 重试完成。';
      } else {
        summary = `已应用规范化，${formatNumber(job.changedDocuments || 0)} 篇文档有改动。`;
      }
      const warnings = (Array.isArray(job.warnings) ? job.warnings : []).filter(Boolean);

      const pill = h('button', {
        type: 'button', className: `wl-taskpill${refreshFailed ? ' attention' : ''}`,
        'aria-expanded': open ? 'true' : 'false', 'aria-controls': open ? 'wl-quality-taskpanel' : undefined,
        onClick: onToggle, title: open ? '收起任务卡片' : '展开任务卡片',
      },
        running ? h('span', { className: 'wl-spin' }) : statusIcon,
        h('span', { className: 'wl-task-pill-label' }, pillLabel),
        h(ChevronDownIcon, { size: 15, className: 'wl-task-pill-chevron', style: { transform: open ? 'rotate(0deg)' : 'rotate(180deg)' } }));

      let panel = null;
      if (open) {
        const head = h('div', { className: 'wl-task-head' },
          running ? h('span', { className: 'wl-task-status-icon' }, h('span', { className: 'wl-spin' })) : statusIcon,
          h('div', { className: 'wl-task-heading' },
            h('strong', { className: 'wl-task-title' }, title),
            h('div', { className: 'wl-task-sub' }, sub)),
          h('button', {
            type: 'button', className: 'wl-task-x', 'aria-label': running ? '收起后台任务' : '关闭后台任务提示',
            title: running ? '收起任务卡片' : '关闭任务提示',
            onClick: running ? onCollapse : onDismiss,
          }, h(CloseIcon, { size: 15 })));
        const bar = h('div', {
          className: `wl-taskbar ${running ? '' : outcome}`.trim(), role: 'progressbar', 'aria-label': `${kindLabel}任务进度`,
          'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': progress,
        }, h('i', { style: { width: `${progress}%` } }));

        const bodyChildren = [];
        if (running) {
          bodyChildren.push(h('div', { className: 'wl-task-current' }, h('strong', null, `${progress}%`),
            ` ${current}${job.total > 0 ? `（已处理 ${formatNumber(job.processed || 0)} / ${formatNumber(job.total)} 篇）` : ''}`));
          if (batch) {
            bodyChildren.push(h('div', { className: 'wl-task-current wl-task-batch' },
              `OCR ${formatNumber(ocrDone)} / ${formatNumber(ocrTotal)} 篇 · 语义索引 ${formatNumber(embedSettled)} / ${formatNumber(embedTotal)} 篇`,
              embedFailedCount ? `（失败 ${formatNumber(embedFailedCount)} 篇）` : '',
              embedPendingCount ? ` · 待嵌入 ${formatNumber(embedPendingCount)} 篇` : '',
              ' · OCR 服务在本批全部识别完成后统一关闭'));
          }
        } else if (!failed) {
          bodyChildren.push(h('div', { className: 'wl-task-current' }, summary, job.operationId ? ` 操作编号 ${job.operationId}。` : ''));
          if (job.operationId) {
            bodyChildren.push(h('div', { className: 'wl-task-current' }, job.kind === 'rollback'
              ? '原文已恢复；索引与缓存已重新核对。' : '可重新打开质量账本查看或回滚最近一次操作。'));
          }
        }
        if (warnings.length) bodyChildren.push(h('div', { className: 'wl-task-msg warn' }, h('strong', null, '需要留意'), warnings.join('；')));
        if (job.error) bodyChildren.push(h('div', { className: 'wl-task-msg err', role: 'alert' }, h('strong', null, '任务提示'), job.error));
        if (refresh === 'error') {
          bodyChildren.push(h('div', { className: 'wl-task-msg err', role: 'alert' }, h('strong', null, '当前列表自动刷新失败'),
            `${refreshError || '未知错误'}。任务结果保存在本地；请点“重试刷新”更新列表，或打开质量账本查看当前状态。`));
        }

        const actionChildren = [];
        if (running) {
          actionChildren.push(h('span', { className: 'wl-task-hint' }, '收起或关闭本卡片都不会中止任务。'));
          actionChildren.push(h('button', { type: 'button', className: 'wl-btn ghost', onClick: onCollapse }, '收起'));
        } else {
          if (refresh === 'refreshing') actionChildren.push(h('button', { type: 'button', className: 'wl-btn primary', disabled: true }, h('span', { className: 'wl-spin' }), '正在更新当前列表…'));
          if (refresh === 'error') actionChildren.push(h('button', { type: 'button', className: 'wl-btn primary', onClick: onRetry }, '重试刷新'));
          actionChildren.push(h('button', { type: 'button', className: 'wl-btn ghost', onClick: () => onView(job) }, '查看质量账本'));
          actionChildren.push(h('button', { type: 'button', className: 'wl-btn ghost', onClick: onDismiss }, '关闭'));
        }
        const body = h('div', { className: 'wl-taskbody' }, ...bodyChildren, h('div', { className: 'wl-task-actions' }, ...actionChildren));
        panel = h('section', { id: 'wl-quality-taskpanel', className: 'wl-taskpanel', role: 'status', 'aria-live': 'polite' }, head, bar, body);
      }
      return h('div', { className: `wl-taskdock${open ? ' expanded' : ' collapsed'}`, role: 'region', 'aria-label': `后台${kindLabel}任务` }, pill, panel);
    }

    function qualityDate(value) {
      if (!value) return '尚未生成';
      const date = new Date(value);
      return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString('zh-CN', { hour12: false });
    }
    function qualityIssueText(issue) {
      if (!issue) return '';
      if (typeof issue === 'string') return issue;
      return issue.title || issue.message || issue.label || issue.code || issue.kind || '需要人工核对';
    }
    function QualityPanel({ onClose, onChanged, job = null, reloadKey = 0, onApply, onRollback, onRetryOcr, onRetryOcrAll }) {
      const [quality, setQuality] = useState(null);
      const [loading, setLoading] = useState(true);
      const [error, setError] = useState('');
      const [busy, setBusy] = useState('');
      const [message, setMessage] = useState('');
      const [ruleIds, setRuleIds] = useState(null);
      const [preview, setPreview] = useState(null);
      const [showDiff, setShowDiff] = useState(false);
      const [riskExpanded, setRiskExpanded] = useState(null);
      const [riskDetail, setRiskDetail] = useState(null);
      const [riskError, setRiskError] = useState('');
      const [riskBusy, setRiskBusy] = useState('');
      const [pendingDetailId, setPendingDetailId] = useState(null);
      const [pendingDetail, setPendingDetail] = useState(null);
      const [pendingDetailError, setPendingDetailError] = useState('');
      const [pendingDetailBusy, setPendingDetailBusy] = useState('');
      const riskToken = useRef(0);
      const pendingDetailToken = useRef(0);
      const mounted = useRef(true);
      const backgroundRunning = job?.status === 'running';
      const locked = !!busy || backgroundRunning;
      const acceptQuality = (next, selectDefaults = false) => {
        if (!next) return;
        setQuality(next);
        if (selectDefaults) setRuleIds((current) => current ?? (next.safeRuleIds || []));
        riskToken.current += 1;
        setRiskExpanded(null); setRiskDetail(null); setRiskError(''); setRiskBusy('');
      };
      useEffect(() => {
        let live = true;
        mounted.current = true;
        (async () => {
          try {
            const result = await request('/quality');
            if (!live) return;
            acceptQuality(result, true);
          } catch (err) {
            if (live) setError(err.message || String(err));
          } finally { if (live) setLoading(false); }
        })();
        return () => { live = false; mounted.current = false; };
      }, [reloadKey]);
      const reload = async (refresh = true) => {
        setBusy('refresh'); setError(''); setMessage('');
        try {
          const result = await request(`/quality${refresh ? '?refresh=1' : ''}`);
          acceptQuality(result, true);
          setPreview(null);
          setMessage(refresh ? '已重新扫描全库文本并更新质量账本。' : '已更新质量账本。');
        } catch (err) { setError(err.message || String(err)); }
        finally { setBusy(''); }
      };
      const toggleRule = (id, checked) => {
        setRuleIds((current) => {
          const base = Array.isArray(current) ? current : [];
          return checked ? [...new Set([...base, id])] : base.filter((item) => item !== id);
        });
        setPreview(null); setMessage('');
      };
      const runPreview = async () => {
        if (!Array.isArray(ruleIds) || ruleIds.length === 0) { setError('请至少选择一条规范化规则'); return; }
        setBusy('preview'); setError(''); setMessage('');
        try {
          const result = await request('/quality-preview', {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ ruleIds, includeDiff: true, diffLimit: 8 }),
          });
          setPreview(result);
          setShowDiff(false);
        } catch (err) { setError(err.message || String(err)); }
        finally { setBusy(''); }
      };
      const runApply = async () => {
        if (!preview || Number(preview.changedDocuments || 0) === 0) return;
        if (backgroundRunning) { setMessage('已有后台质量任务正在处理，请等待右下角任务完成后继续。'); return; }
        setBusy('apply'); setError(''); setMessage('');
        try {
          if (typeof onApply !== 'function') throw new Error('后台任务入口不可用，请刷新页面后重试');
          await onApply(ruleIds);
          setPreview(null);
        } catch (err) { setError(err.message || String(err)); }
        finally { if (mounted.current) setBusy(''); }
      };
      const runRollback = async () => {
        if (backgroundRunning) { setMessage('已有后台质量任务正在处理，请等待右下角任务完成后继续。'); return; }
        setBusy('rollback'); setError(''); setMessage('');
        try {
          setPreview(null);
          if (typeof onRollback !== 'function') throw new Error('后台任务入口不可用，请刷新页面后重试');
          await onRollback();
        } catch (err) { setError(err.message || String(err)); }
        finally { if (mounted.current) setBusy(''); }
      };
      const runRetryOcr = async (item) => {
        if (!item || locked) return;
        if (backgroundRunning) { setMessage('已有后台质量任务正在处理，请等待右下角任务完成后继续。'); return; }
        setError(''); setMessage('');
        if (typeof onRetryOcr !== 'function') { setError('后台任务入口不可用，请刷新页面后重试'); return; }
        // Starting is fast; the OCR itself is polled through the background
        // quality job and is not cancelled when this dialog closes.
        setBusy(`pending:${item.id}:retry_ocr`);
        try {
          await onRetryOcr(item);
        } catch (err) {
          if (mounted.current) setError(err?.message || String(err));
        } finally {
          if (mounted.current) setBusy('');
        }
      };
      const runRetryOcrAll = async () => {
        if (locked) return;
        if (!Array.isArray(quality?.pendingList) || quality.pendingList.length === 0) return;
        if (backgroundRunning) { setMessage('已有后台质量任务正在处理，请等待右下角任务完成后继续。'); return; }
        setError(''); setMessage('');
        if (typeof onRetryOcrAll !== 'function') { setError('后台任务入口不可用，请刷新页面后重试'); return; }
        setBusy('retry_all');
        try {
          await onRetryOcrAll();
        } catch (err) {
          if (mounted.current) setError(err?.message || String(err));
        } finally {
          if (mounted.current) setBusy('');
        }
      };
      const resolvePending = async (item, action) => {
        setBusy(`pending:${item.id}:${action}`); setError(''); setMessage('');
        try {
          const result = await request('/quality-pending', {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id: item.id, action }),
          });
          if (result.overview) setQuality(result.overview);
          pendingDetailToken.current += 1;
          setPendingDetailId(null); setPendingDetail(null); setPendingDetailError(''); setPendingDetailBusy('');
          if (action === 'discard') setMessage(`已舍弃待审导入《${item.title || item.source}》的记录，未写入知识库。`);
          else if (action === 'accept') setMessage(`已接受风险并入库《${item.title || item.source}》；写入前仍会应用安全规则，原文未改。`);
          if (typeof onChanged === 'function') onChanged();
        } catch (err) { setError(err.message || String(err)); }
        finally { setBusy(''); }
      };
      const toggleRiskDetail = async (group) => {
        if (riskExpanded === group.id) {
          riskToken.current += 1;
          setRiskExpanded(null); setRiskDetail(null); setRiskError(''); setRiskBusy('');
          return;
        }
        const token = riskToken.current + 1;
        riskToken.current = token;
        setRiskExpanded(group.id); setRiskDetail(null); setRiskError(''); setRiskBusy(group.id);
        try {
          const result = await request(`/quality-risk?flag=${encodeURIComponent(group.id)}&limit=40&offset=0`);
          if (riskToken.current === token) setRiskDetail(result);
        } catch (err) {
          if (riskToken.current === token) setRiskError(err.message || String(err));
        } finally {
          if (riskToken.current === token) setRiskBusy('');
        }
      };
      const togglePendingDetail = async (item) => {
        if (pendingDetailId === item.id) {
          pendingDetailToken.current += 1;
          setPendingDetailId(null); setPendingDetail(null); setPendingDetailError(''); setPendingDetailBusy('');
          return;
        }
        const token = pendingDetailToken.current + 1;
        pendingDetailToken.current = token;
        setPendingDetailId(item.id); setPendingDetail(null); setPendingDetailError(''); setPendingDetailBusy(item.id);
        try {
          const result = await request(`/quality-pending-detail?id=${encodeURIComponent(item.id)}`);
          if (pendingDetailToken.current === token) setPendingDetail(result);
        } catch (err) {
          if (pendingDetailToken.current === token) setPendingDetailError(err.message || String(err));
        } finally {
          if (pendingDetailToken.current === token) setPendingDetailBusy('');
        }
      };
      const safeRules = Array.isArray(quality?.rules) ? quality.rules.filter((rule) => (quality.safeRuleIds || []).includes(rule.id)) : [];
      const selectedCount = Array.isArray(ruleIds) ? ruleIds.length : 0;
      const totals = quality?.totals || {};
      const checks = Array.isArray(quality?.checks) ? quality.checks : [];
      const failedChecks = checks.filter((check) => !check.ok).length;
      const groups = Array.isArray(quality?.issueGroups) ? quality.issueGroups.filter((group) => Number(group.documents || 0) > 0 || Number(group.occurrences || 0) > 0) : [];
      const flagGroups = Array.isArray(quality?.issueGroups) ? quality.issueGroups : [];
      const pending = Array.isArray(quality?.pendingList) ? quality.pendingList : [];
      const latest = quality?.latestAppliedOperation || null;
      const previewDocs = Array.isArray(preview?.documents) ? preview.documents : [];
      const groupLabel = (id) => flagGroups.find((group) => group.id === id)?.label || id;
      const pendingSamples = pendingDetail ? Object.entries(pendingDetail.samples || {}).filter(([, rows]) => Array.isArray(rows) && rows.length > 0) : [];
      const pendingRules = pendingDetail && Array.isArray(pendingDetail.autoFixableRules)
        ? pendingDetail.autoFixableRules.map((id) => safeRules.find((rule) => rule.id === id)?.label || (quality?.rules || []).find((rule) => rule.id === id)?.label || id) : [];
      const renderPendingDetail = () => {
        if (pendingDetailError) return h('div', { className: 'wl-msg err', role: 'alert' }, `预检详情读取失败：${pendingDetailError}`);
        if (!pendingDetail) return h('div', { className: 'wl-quality-empty' }, h('span', { className: 'wl-spin' }), ' 正在读取预检详情…');
        const highlights = pendingDetail.highlights || {};
        const markers = highlights.pageMarkers || {};
        const pua = highlights.pua || {};
        const issues = Array.isArray(pendingDetail.issues) ? pendingDetail.issues : [];
        return h('div', { className: 'wl-pending-detail' },
          h('div', { className: 'wl-pending-detail-meta' },
            `来源：${pendingDetail.source || '—'} · 集合：${pendingDetail.collection || '—'} · 抽取器：${pendingDetail.extractor || '—'}${pendingDetail.pages ? ` · ${formatNumber(pendingDetail.pages)} 页` : ''}`),
          h('div', { className: 'wl-pending-detail-meta' },
            `有效字符约 ${formatNumber(highlights.effectiveChars || 0)} · 页标记 ${formatNumber(markers.count || 0)}${markers.declared ? ` / ${formatNumber(markers.declared)}` : ''}${Array.isArray(markers.missing) && markers.missing.length ? ` · 缺第 ${markers.missing.slice(0, 8).join('、')}${markers.missing.length > 8 ? ' 等' : ''} 页` : ''} · PUA ${formatNumber(pua.total || 0)}`),
          pendingRules.length ? h('div', { className: 'wl-pending-detail-meta' }, `自动可修复规则：${pendingRules.join('、')}`) : null,
          issues.length ? h('ul', { className: 'wl-quality-issues' }, issues.map((issue) => h('li', { key: issue.code || issue.title },
            h('strong', null, issue.title || issue.code),
            h('span', null, ` · ${issue.severity === 'high' ? '高风险' : issue.severity === 'medium' ? '中风险' : issue.severity === 'low' ? '低风险' : '提示'}${issue.autoFixable ? ' · 可自动修复' : ''}${issue.count ? ` · ${formatNumber(issue.count)} 处` : ''}`),
            issue.detail ? h('div', { className: 'wl-quality-hint' }, issue.detail) : null))) : null,
          pendingSamples.length ? h('div', { className: 'wl-sample-groups' }, pendingSamples.map(([kind, rows]) => h('div', { className: 'wl-sample-group', key: kind },
            h('strong', null, groupLabel(kind)),
            rows.slice(0, 3).map((row, index) => h('div', { className: 'wl-sample', key: index }, row.context || row.value || ''))))) : null,
          h('div', { className: 'wl-quality-foot-note' }, pendingDetail.note || '详情只列出预检样本；是否继续入库由你决定。'));
      };
      const renderRiskDetail = () => {
        if (riskError) return h('div', { className: 'wl-msg err', role: 'alert' }, `风险详情读取失败：${riskError}`);
        if (!riskDetail) return h('div', { className: 'wl-quality-empty' }, h('span', { className: 'wl-spin' }), ' 正在读取风险详情…');
        const docs = Array.isArray(riskDetail.documents) ? riskDetail.documents : [];
        return h('div', { className: 'wl-risk-detail' },
          h('div', { className: 'wl-risk-detail-head' },
            h('strong', null, riskDetail.label || groupLabel(riskDetail.flag)),
            h('span', null, `共 ${formatNumber(riskDetail.total || 0)} 篇 · 仅显示前 ${formatNumber(docs.length)} 篇`),
            riskDetail.note ? h('span', null, riskDetail.note) : null),
          docs.length ? h('div', { className: 'wl-risk-doc-list' }, docs.map((doc) => h('div', { className: 'wl-risk-doc', key: doc.rel },
            h('div', { className: 'wl-risk-doc-head' },
              h('strong', null, doc.title || doc.rel),
              h('span', { className: 'wl-risk-count' }, Object.entries(doc.counts || {}).filter(([, value]) => Number(value) > 0).map(([id, value]) => `${groupLabel(id)} ${formatNumber(value)} 处`).join('、') || `${groupLabel(riskDetail.flag)} ${formatNumber(doc.count || 0)} 处`)),
            h('small', null, doc.rel),
            Array.isArray(doc.samples) && doc.samples.length ? h('div', { className: 'wl-risk-samples' }, doc.samples.slice(0, 3).map((sample, index) => h('div', { className: 'wl-sample', key: index }, sample.context || sample.value || ''))) : null))) : h('div', { className: 'wl-quality-empty' }, '没有找到匹配文档。'));
      };
      return h('div', {
        className: 'wl-overlay', role: 'presentation',
        onMouseDown: (event) => { if (event.target === event.currentTarget) onClose(); },
      }, h('section', { className: 'wl-modal wl-quality', role: 'dialog', 'aria-modal': 'true', 'aria-label': '全库质量账本' },
        h('header', { className: 'wl-modal-head' },
          h('div', { className: 'wl-modal-badges' },
            h('span', { className: 'wl-badge' }, '全库质量账本'),
            quality?.rulesVersion ? h('span', { className: 'wl-badge neutral' }, `规则 ${quality.rulesVersion}`) : null,
            failedChecks ? h('span', { className: 'wl-badge' }, `${failedChecks} 项一致性检查未通过`) : (quality ? h('span', { className: 'wl-badge neutral' }, '缓存与索引一致') : null)),
          h('h2', null, '全库质量账本'),
          h('button', { type: 'button', className: 'wl-close', 'aria-label': '关闭质量账本', title: '关闭', onClick: onClose }, h(CloseIcon, { size: 16 }))),
        h('div', { className: 'wl-modal-body' },
          h('p', { className: 'wl-quality-intro' }, '这里只检查并规范化 Markdown 文本：不改原始 PDF、不改导入清单、不猜公式符号。应用前可预览，应用前会先逐字节备份，应用后可回滚最近一次；所有质量信息都只是文本层面的提示，不代表内容真实或正确。'),
          backgroundRunning ? h('div', { className: 'wl-msg ok', role: 'status' }, `后台${qualityKindLabel(job)}正在进行（${qualityProgress(job)}%）：可以关闭本窗口继续浏览、搜索或切换页面，进度见右下角任务卡片。关闭本窗口不会中止任务。`) : null,
          error ? h('div', { className: 'wl-msg err', role: 'alert' }, `质量操作未完成：${error}`) : null,
          message ? h('div', { className: 'wl-msg ok', role: 'status' }, message) : null,
          loading ? h('div', { className: 'wl-quality-empty' }, h('span', { className: 'wl-spin' }), ' 正在读取质量账本…')
            : !quality ? h('div', { className: 'wl-quality-empty' }, '还没有可用的质量账本。可以点击下方“重新扫描”。')
              : h(React.Fragment, null,
                h('div', { className: 'wl-quality-grid' },
                  h('div', { className: 'wl-quality-tile' }, h('b', null, formatNumber(totals.documents)), h('span', null, '全部文档')),
                  h('div', { className: 'wl-quality-tile' }, h('b', null, formatNumber(totals.cleanDocuments)), h('span', null, '无提示项')),
                  h('div', { className: 'wl-quality-tile' }, h('b', null, formatNumber(totals.noticeDocuments)), h('span', null, '仅可自动提示')),
                  h('div', { className: 'wl-quality-tile' }, h('b', null, formatNumber(totals.reviewDocuments)), h('span', null, '需人工复核')),
                  h('div', { className: 'wl-quality-tile' }, h('b', null, formatNumber(pending.length || totals.pending || 0)), h('span', null, '待审导入'))),
                h('div', { className: 'wl-quality-foot-note' }, `账本生成于 ${qualityDate(quality.generatedAt)} · 扫描规则 v${quality.rulesVersion || '—'} · 一致性检查 ${checks.length - failedChecks}/${checks.length} 通过`),
                pending.length ? h('div', { className: 'wl-quality-section' },
                  h('div', { className: 'wl-quality-pending-head' },
                    h('h3', null, `待审导入（${pending.length}）`),
                    h('button', {
                      type: 'button', className: 'wl-btn primary', disabled: locked || !pending.length,
                      onClick: runRetryOcrAll,
                      title: '按当前待审列表顺序逐篇在后台重新 OCR；可关闭本窗口，进度见右下角任务卡片',
                    }, busy === 'retry_all' ? '正在启动全部重新 OCR…' : '一键全部重新 OCR')),
                  h('div', { className: 'wl-quality-pending' }, pending.map((item) => h('div', { className: 'wl-quality-pending-row', key: item.id },
                    h('strong', null, item.title || item.source || item.id),
                    h('small', null, `${item.collection || '未指定集合'} · ${item.source || '未知来源'}`),
                    Array.isArray(item.issues) && item.issues.length ? h('small', null, `原因：${item.issues.map(qualityIssueText).filter(Boolean).join('；')}`) : null,
                    h('div', { className: 'wl-quality-pending-actions' },
                      h('button', { type: 'button', className: 'wl-btn ghost', 'aria-expanded': pendingDetailId === item.id, onClick: () => togglePendingDetail(item) }, pendingDetailId === item.id ? '收起详情' : pendingDetailBusy === item.id ? '读取中…' : '查看详情'),
                      h('button', { type: 'button', className: 'wl-btn primary', disabled: locked, onClick: () => resolvePending(item, 'accept') }, busy === `pending:${item.id}:accept` ? '入库中…' : '接受风险并入库'),
                      h('button', { type: 'button', className: 'wl-btn ghost', disabled: locked, onClick: () => runRetryOcr(item), title: '在后台重新 OCR；关闭本窗口不会中止任务' }, busy === `pending:${item.id}:retry_ocr` ? '正在启动…' : '重新 OCR'),
                      h('button', { type: 'button', className: 'wl-btn danger', disabled: locked, onClick: () => resolvePending(item, 'discard') }, busy === `pending:${item.id}:discard` ? '处理中…' : '舍弃')),
                    pendingDetailId === item.id ? renderPendingDetail() : null)))) : null,
                h('div', { className: 'wl-quality-section' },
                  h('h3', null, '文本质量分布（提示项，不是内容准确性结论）'),
                  groups.length ? h('div', { className: 'wl-quality-groups' }, groups.map((group) => h(React.Fragment, { key: group.id },
                    h('button', { type: 'button', className: 'wl-quality-row wl-quality-row-toggle', 'aria-expanded': riskExpanded === group.id, onClick: () => toggleRiskDetail(group) },
                      h('div', { className: 'wl-quality-name' }, group.label || group.id, h('span', { className: 'wl-quality-hint' }, group.hint || ''), h('span', { className: 'wl-quality-hint' }, `严重度：${group.severity === 'review' ? '需人工复核' : '提示'}`)),
                      h('span', { className: 'wl-quality-num' }, `${formatNumber(group.documents)} 篇 · ${formatNumber(group.occurrences)} 处`, h('span', { className: 'wl-quality-chevron' }, riskExpanded === group.id ? '收起' : (riskBusy === group.id ? '读取中…' : '查看文档')))),
                    riskExpanded === group.id ? (riskBusy === group.id && !riskDetail ? h('div', { className: 'wl-risk-detail' }, renderRiskDetail()) : h('div', { className: 'wl-risk-detail' }, renderRiskDetail())) : null))) : h('div', { className: 'wl-quality-empty' }, '当前没有命中的质量提示项。'),
                  checks.length ? h('div', { className: 'wl-quality-section' },
                    h('h3', null, '缓存与索引一致性检查'),
                    h('div', { className: 'wl-quality-checks' }, checks.map((check) => h('div', { className: 'wl-quality-row', key: check.id },
                      h('span', { className: 'wl-quality-name' }, check.label || check.id),
                      h('span', { className: `wl-quality-num ${check.ok ? 'ok' : 'bad'}` }, check.ok ? '通过' : `未通过：期望 ${check.expected ?? '—'}，实际 ${check.actual ?? '—'}`))))) : null),
                h('div', { className: 'wl-quality-section' },
                  h('h3', null, '安全规范化（只处理确定性字符问题）'),
                  safeRules.map((rule) => h('label', { className: 'wl-quality-rule', key: rule.id },
                    h('input', { type: 'checkbox', checked: Array.isArray(ruleIds) && ruleIds.includes(rule.id), disabled: locked, onChange: (event) => toggleRule(rule.id, event.target.checked) }),
                    h('div', null, h('strong', null, rule.label || rule.id), h('span', null, rule.description || '')))),
                  h('div', { className: 'wl-quality-actions' },
                    h('button', { type: 'button', className: 'wl-btn', disabled: locked || selectedCount === 0, onClick: runPreview, title: '先逐篇预览，不改动任何文件' }, busy === 'preview' ? h('span', { className: 'wl-spin' }) : null, busy === 'preview' ? '正在预览…' : '预览修改'),
                    h('button', { type: 'button', className: 'wl-btn primary', disabled: locked || !preview || Number(preview.changedDocuments || 0) === 0, onClick: runApply, title: backgroundRunning ? '后台任务运行中，请稍候' : preview ? '备份后在后台应用，不阻塞界面' : '请先预览修改' }, busy === 'apply' ? h('span', { className: 'wl-spin' }) : null, busy === 'apply' ? '正在启动后台任务…' : backgroundRunning ? '后台运行中…' : '应用规范化'),
                    h('button', { type: 'button', className: 'wl-btn ghost', disabled: locked, onClick: () => reload(true), title: '重新检查全库 Markdown 与缓存/索引' }, busy === 'refresh' ? '扫描中…' : '重新扫描')),
                  preview ? h('div', { className: 'wl-quality-section wl-quality-preview' },
                    h('h3', null, `预览：${formatNumber(preview.changedDocuments)} 篇将改动，共 ${formatNumber(preview.totalChanges)} 处`),
                    h('div', { className: 'wl-quality-foot-note' }, `扫描 ${formatNumber(preview.scannedDocuments)} 篇；预览不写入、不重嵌、不改清单。列出前 ${Math.min(previewDocs.length, 30)} 篇。`),
                    previewDocs.length ? h('div', { className: 'wl-quality-changes' }, previewDocs.slice(0, 30).map((row) => h('div', { className: 'wl-quality-row', key: row.rel },
                      h('div', { className: 'wl-quality-name' }, row.rel, h('span', { className: 'wl-quality-hint' }, `${formatNumber(row.totalChanges)} 处修改 · ${(row.applied || []).map((item) => item.label || item.id).join('、')}${row.diff && showDiff && Array.isArray(row.diff.changedLines) ? '' : ''}`),
                        showDiff && row.diff && Array.isArray(row.diff.changedLines) && row.diff.changedLines.length ? h('div', { className: 'wl-quality-diff' }, row.diff.changedLines.slice(0, 2).map((line) => `L${line.line}\n− ${line.before}\n+ ${line.after}`).join('\n\n')) : null),
                      h('span', { className: 'wl-quality-num' }, `${formatNumber(row.bytesBefore)} → ${formatNumber(row.bytesAfter)} B`)))) : h('div', { className: 'wl-quality-empty' }, '按当前规则没有需要修改的文档。'),
                    previewDocs.some((row) => row.diff) ? h('div', { className: 'wl-quality-actions' }, h('button', { type: 'button', className: 'wl-btn ghost', onClick: () => setShowDiff((value) => !value) }, showDiff ? '收起逐行差异' : '展开逐行差异（最多前 8 篇）')) : null,
                    preview.truncated ? h('p', { className: 'wl-quality-foot-note' }, '改动文档超过 200 篇，界面只列出前 200 篇；应用会处理全部符合规则的文件。') : null) : null,
                  latest ? h('div', { className: 'wl-quality-section' },
                    h('h3', null, '最近一次已应用的规范化'),
                    h('div', { className: 'wl-quality-foot-note', style: { marginBottom: '7px' } }, `操作 ${latest.id} · ${qualityDate(latest.appliedAt || latest.startedAt)} · ${formatNumber(latest.changedDocuments)} 篇${latest.rulesVersion ? ` · 规则 v${latest.rulesVersion}` : ''}`),
                    h('button', { type: 'button', className: 'wl-btn danger', disabled: locked, onClick: runRollback, title: '把最近一次规范化改动逐字节恢复到应用前，并重嵌和刷新账本' }, busy === 'rollback' ? h('span', { className: 'wl-spin' }) : null, busy === 'rollback' ? '正在启动后台任务…' : backgroundRunning ? '后台运行中…' : '回滚最近一次规范化')) : h('div', { className: 'wl-quality-foot-note', style: { marginTop: '13px' } }, '尚未应用过规范化操作。')))),
        h('footer', { className: 'wl-modal-foot' },
          h('span', { className: 'wl-foot-hint' }, '质量账本只描述可观察的文本与索引状态，不判断论文内容对错。'),
          h('button', { type: 'button', className: 'wl-btn ghost', onClick: onClose }, '关闭'))));
    }

    function KnowledgeBrowser() {
      const [data, setData] = useState(null);
      const [error, setError] = useState('');
      const [reloading, setReloading] = useState(false);
      const [collection, setCollection] = useState('all');
      const [domain, setDomain] = useState('all');
      const [format, setFormat] = useState('all');
      const [sort, setSort] = useState('relevance');
      const [query, setQuery] = useState('');
      const [limit, setLimit] = useState(PAGE_SIZE);
      const [view, setView] = useState('card');
      const [viewSaving, setViewSaving] = useState(false);
      const [selectedId, setSelectedId] = useState(null);
      const [openingId, setOpeningId] = useState(null);
      const [toast, setToast] = useState('');
      const [importOpen, setImportOpen] = useState(false);
      const [importJob, setImportJob] = useState(null);
      const [taskOpen, setTaskOpen] = useState(false);
      const [importNotice, setImportNotice] = useState('');
      const [importRefresh, setImportRefresh] = useState('idle');
      const [importRefreshError, setImportRefreshError] = useState('');
      const [detailsOpen, setDetailsOpen] = useState(false);
      const [classificationOpen, setClassificationOpen] = useState(false);
      const [qualityOpen, setQualityOpen] = useState(false);
      const [qualityJob, setQualityJob] = useState(null);
      const [qualityTaskOpen, setQualityTaskOpen] = useState(false);
      const [qualityRefresh, setQualityRefresh] = useState('idle');
      const [qualityRefreshError, setQualityRefreshError] = useState('');
      const [qualityReloadKey, setQualityReloadKey] = useState(0);
      const [searchMode, setSearchMode] = useState('keyword');
      const [searchResult, setSearchResult] = useState(null);
      const [searching, setSearching] = useState(false);
      const [searchError, setSearchError] = useState('');
      const [metadataState, setMetadataState] = useState(null);
      const [metadataStarting, setMetadataStarting] = useState(false);
      const [autoClassificationState, setAutoClassificationState] = useState(null);
      const [autoClassificationStarting, setAutoClassificationStarting] = useState(false);
      const toastTimer = useRef(null);
      const viewBusy = useRef(false);
      const runtimeBusy = useRef(false);
      const searchSerial = useRef(0);
      const searchAbort = useRef(null);
      const searchBusy = useRef(false);
      const importJobRef = useRef(null);
      const importEpoch = useRef(0);
      const importRefreshJob = useRef('');
      const qualityJobRef = useRef(null);
      const qualityEpoch = useRef(0);
      const qualityRefreshJob = useRef('');
      const mountedRef = useRef(false);

      const showToast = useCallback((text) => {
        setToast(text); clearTimeout(toastTimer.current); toastTimer.current = setTimeout(() => setToast(''), 4200);
      }, []);
      const cancelRemoteSearch = () => {
        searchSerial.current += 1;
        if (searchAbort.current) { searchAbort.current.abort(); searchAbort.current = null; }
        searchBusy.current = false;
        setSearching(false);
      };
      const adoptImportJob = useCallback((next) => {
        importJobRef.current = next;
        setImportJob(next);
      }, []);
      const clearImportTask = useCallback((job) => {
        if (job) writeImportMarker(IMPORT_DISMISSED_KEY, job.id);
        writeImportMarker(IMPORT_ACTIVE_KEY, '');
        importJobRef.current = null;
        setImportJob(null);
        setTaskOpen(false); setImportNotice(''); setImportRefresh('idle'); setImportRefreshError('');
      }, []);

      // Reattach after this page remounts or the window reloads. The backend
      // keeps the current job in memory, so a short retry also catches a job
      // whose POST was still in flight while the user switched pages.
      useEffect(() => {
        mountedRef.current = true;
        let live = true;
        let timer = null;
        let attempt = 0;
        const epoch = ++importEpoch.current;
        const delays = [0, 400, 900, 1800, 3000, 5000];
        const recover = async () => {
          try {
            const result = await request('/import-current');
            if (!live || epoch !== importEpoch.current) return;
            const job = result?.job;
            if (job) {
              if (job.state === 'running') {
                writeImportMarker(IMPORT_ACTIVE_KEY, job.id);
                adoptImportJob(job); setTaskOpen(false); setImportNotice('');
              } else if (readImportMarker(IMPORT_DISMISSED_KEY) !== job.id && readImportMarker(IMPORT_DISMISSED_KEY) !== `interrupted:${job.id}`) {
                writeImportMarker(IMPORT_ACTIVE_KEY, '');
                adoptImportJob(job); setTaskOpen(true); setImportNotice('');
              } else {
                // A dismissed terminal job can still be the current job while a
                // just-submitted POST is in flight. Keep probing briefly so the
                // new task is not missed after a quick page switch.
                attempt += 1;
                if (attempt < delays.length) timer = setTimeout(recover, delays[attempt] - delays[attempt - 1]);
              }
              return;
            }
            const activeId = readImportMarker(IMPORT_ACTIVE_KEY);
            if (activeId) {
              const pendingAt = activeId.startsWith('pending:') ? Number(activeId.slice('pending:'.length)) : NaN;
              if (Number.isFinite(pendingAt) && Date.now() - pendingAt < 15000) {
                attempt += 1;
                if (attempt < delays.length) { timer = setTimeout(recover, delays[attempt] - delays[attempt - 1]); return; }
              }
              writeImportMarker(IMPORT_ACTIVE_KEY, '');
              adoptImportJob({
                id: `interrupted:${activeId}`, state: 'interrupted', collection: '', totals: null,
                message: '后台任务状态已丢失，无法确认这次处理的结果。',
                error: 'DSH 服务可能已重启，或任务在页面离开期间结束。请关闭提示后重新打开知识库，检查已写入的文件；这次导入不会自动重试。',
              });
              setTaskOpen(true); setImportNotice('');
              return;
            }
            attempt += 1;
            if (attempt < delays.length) timer = setTimeout(recover, delays[attempt] - delays[attempt - 1]);
          } catch (err) {
            if (!live || epoch !== importEpoch.current) return;
            attempt += 1;
            if (attempt < delays.length) timer = setTimeout(recover, delays[attempt] - delays[attempt - 1]);
            else showToast(`无法恢复后台任务状态：${err?.message || err}`);
          }
        };
        timer = setTimeout(recover, 0);
        return () => { mountedRef.current = false; live = false; if (timer) clearTimeout(timer); importEpoch.current += 1; };
      }, [adoptImportJob, showToast]);

      // Poll only holds import state. It never locks the page or resets the
      // reader's search/filter state; that happens only when the user opts in.
      useEffect(() => {
        const job = importJob;
        if (!job || job.state !== 'running' || !job.id || String(job.id).startsWith('interrupted:')) return undefined;
        let live = true;
        let timer = null;
        const tick = async () => {
          try {
            const next = await request(`/import-status?id=${encodeURIComponent(job.id)}`);
            if (!live) return;
            setImportNotice('');
            adoptImportJob(next);
            if (next.state === 'running') {
              writeImportMarker(IMPORT_ACTIVE_KEY, next.id);
              timer = setTimeout(tick, 700);
            } else {
              writeImportMarker(IMPORT_ACTIVE_KEY, '');
            }
          } catch (err) {
            if (!live) return;
            if (err?.status === 404) {
              setImportNotice('');
              setTaskOpen(true);
              adoptImportJob({
                id: `interrupted:${job.id}`, state: 'interrupted', collection: job.collection || '', totals: null,
                message: '后台任务状态已丢失，无法确认这次处理的结果。',
                error: 'DSH 服务可能已重启，或任务在页面离开期间结束。请关闭提示后重新打开知识库，检查已写入的文件；这次导入不会自动重试。',
              });
              return;
            }
            setImportNotice(`暂时无法读取任务进度：${err?.message || err}。正在重试…`);
            timer = setTimeout(tick, 1500);
          }
        };
        timer = setTimeout(tick, 500);
        return () => { live = false; if (timer) clearTimeout(timer); };
      }, [importJob?.id, importJob?.state, adoptImportJob]);

      const refreshAfterImport = useCallback(async (job) => {
        if (!job || job.state === 'running' || !job.id) return;
        if (importRefreshJob.current === job.id) return;
        importRefreshJob.current = job.id;
        setImportRefresh('refreshing'); setImportRefreshError('');
        try {
          const overview = await request('/refresh', { method: 'POST' });
          if (importRefreshJob.current !== job.id) return;
          // The request may outlive this mount. A fully successful import is
          // safe to mark as seen; warning/error reports stay unacknowledged so
          // the next mount can still show the problem and retry.
          if (importOutcome(job) === 'done' && !String(job.id).startsWith('interrupted:')) writeImportMarker(IMPORT_DISMISSED_KEY, job.id);
          if (!mountedRef.current) return;
          setData(overview);
          setImportRefresh('done');
        } catch (err) {
          if (importRefreshJob.current !== job.id) return;
          importRefreshJob.current = '';
          if (!mountedRef.current) return;
          setImportRefresh('error'); setImportRefreshError(err?.message || String(err));
        }
      }, []);

      // A terminal job refreshes the catalogue once, without cancelling an
      // in-flight semantic search or moving any of the reader's controls.
      useEffect(() => {
        if (!importJob || importJob.state === 'running') return;
        refreshAfterImport(importJob);
      }, [importJob?.id, importJob?.state, refreshAfterImport]);

      const beginImport = useCallback(async ({ paths, collection }) => {
        if (importJobRef.current?.state === 'running') {
          setTaskOpen(true);
          throw new Error('已有后台任务正在处理，请先等待完成。');
        }
        importEpoch.current += 1;
        const pendingId = `pending:${Date.now()}`;
        writeImportMarker(IMPORT_ACTIVE_KEY, pendingId);
        let started;
        try {
          started = await request('/import', {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ paths, collection }), timeoutMs: 20000,
          });
        } catch (err) {
          if (err?.status === 409) {
            try {
              const result = await request('/import-current');
              if (result?.job?.id) {
                const attached = result.job;
                writeImportMarker(IMPORT_DISMISSED_KEY, '');
                writeImportMarker(IMPORT_ACTIVE_KEY, attached.state === 'running' ? attached.id : '');
                importRefreshJob.current = '';
                adoptImportJob(attached); setTaskOpen(true); setImportNotice('');
                setImportRefresh('idle'); setImportRefreshError(''); setImportOpen(false);
                return;
              }
            } catch { /* surface the original conflict below */ }
          }
          if (readImportMarker(IMPORT_ACTIVE_KEY) === pendingId) writeImportMarker(IMPORT_ACTIVE_KEY, '');
          throw err;
        }
        importRefreshJob.current = '';
        writeImportMarker(IMPORT_ACTIVE_KEY, started.id);
        writeImportMarker(IMPORT_DISMISSED_KEY, '');
        adoptImportJob(started);
        setTaskOpen(true); setImportNotice('');
        setImportRefresh('idle'); setImportRefreshError('');
        setImportOpen(false);
      }, [adoptImportJob]);

      const adoptQualityJob = useCallback((next) => {
        qualityJobRef.current = next;
        setQualityJob(next);
      }, []);
      const dismissQualityTask = useCallback((job) => {
        if (job) writeImportMarker(QUALITY_DISMISSED_KEY, job.id);
        writeImportMarker(QUALITY_ACTIVE_KEY, '');
        qualityJobRef.current = null;
        setQualityJob(null);
        setQualityTaskOpen(false);
        setQualityRefresh('idle'); setQualityRefreshError('');
      }, []);

      // A normalization/rollback task keeps running on the server even if the
      // user closes the panel, switches pages or reloads this window. Reattach
      // to the current job and restore its dock card without blocking the page.
      useEffect(() => {
        let live = true;
        let timer = null;
        let attempt = 0;
        const epoch = ++qualityEpoch.current;
        const delays = [0, 400, 900, 1800, 3000, 5000];
        const interrupted = (activeId, job = null) => ({
          id: `interrupted:${activeId}`,
          kind: job?.kind === 'rollback' ? 'rollback' : job?.kind === 'ocr_retry_all' ? 'ocr_retry_all' : job?.kind === 'ocr_retry' ? 'ocr_retry' : 'apply',
          status: 'interrupted', phase: 'interrupted', progress: 0,
          message: '后台质量任务状态已丢失，无法确认这次处理的结果。',
          error: 'DSH 服务可能已重启，或任务在页面离开期间结束。请打开质量账本查看当前一致性；这次操作不会自动重试。',
        });
        const recover = async () => {
          try {
            const result = await request('/quality-current');
            if (!live || epoch !== qualityEpoch.current) return;
            const job = result?.job;
            if (job) {
              if (job.status === 'running') {
                writeImportMarker(QUALITY_ACTIVE_KEY, job.id);
                adoptQualityJob(job); setQualityTaskOpen(false);
              } else if (readImportMarker(QUALITY_DISMISSED_KEY) !== job.id && readImportMarker(QUALITY_DISMISSED_KEY) !== `interrupted:${job.id}`) {
                writeImportMarker(QUALITY_ACTIVE_KEY, '');
                adoptQualityJob(job); setQualityTaskOpen(true);
              } else {
                attempt += 1;
                if (attempt < delays.length) timer = setTimeout(recover, delays[attempt] - delays[attempt - 1]);
              }
              return;
            }
            const activeId = readImportMarker(QUALITY_ACTIVE_KEY);
            if (activeId) {
              const pendingAt = activeId.startsWith('pending:') ? Number(activeId.slice('pending:'.length)) : NaN;
              if (Number.isFinite(pendingAt) && Date.now() - pendingAt < 15000) {
                attempt += 1;
                if (attempt < delays.length) { timer = setTimeout(recover, delays[attempt] - delays[attempt - 1]); return; }
              }
              writeImportMarker(QUALITY_ACTIVE_KEY, '');
              adoptQualityJob(interrupted(activeId)); setQualityTaskOpen(true);
              return;
            }
            attempt += 1;
            if (attempt < delays.length) timer = setTimeout(recover, delays[attempt] - delays[attempt - 1]);
          } catch {
            if (!live || epoch !== qualityEpoch.current) return;
            attempt += 1;
            if (attempt < delays.length) timer = setTimeout(recover, delays[attempt] - delays[attempt - 1]);
          }
        };
        timer = setTimeout(recover, 0);
        return () => { live = false; if (timer) clearTimeout(timer); qualityEpoch.current += 1; };
      }, [adoptQualityJob]);

      // Poll only updates the job card; the reader can search, filter and close
      // the quality panel while the server is still working.
      useEffect(() => {
        const job = qualityJob;
        if (!job || job.status !== 'running' || !job.id || String(job.id).startsWith('interrupted:')) return undefined;
        let live = true;
        let timer = null;
        const tick = async () => {
          try {
            const next = await request(`/quality-status?id=${encodeURIComponent(job.id)}`);
            if (!live) return;
            adoptQualityJob(next);
            if (next.status === 'running') {
              writeImportMarker(QUALITY_ACTIVE_KEY, next.id);
              timer = setTimeout(tick, 800);
            } else {
              writeImportMarker(QUALITY_ACTIVE_KEY, '');
            }
          } catch (err) {
            if (!live) return;
            if (err?.status === 404) {
              writeImportMarker(QUALITY_ACTIVE_KEY, '');
              adoptQualityJob({
                id: `interrupted:${job.id}`, kind: job.kind, status: 'interrupted', phase: 'interrupted', progress: 0,
                message: '后台质量任务状态已丢失，无法确认这次处理的结果。',
                error: 'DSH 服务可能已重启，或任务在页面离开期间结束。请打开质量账本查看当前一致性；这次操作不会自动重试。',
              });
              setQualityTaskOpen(true);
              return;
            }
            timer = setTimeout(tick, 1500);
          }
        };
        timer = setTimeout(tick, 500);
        return () => { live = false; if (timer) clearTimeout(timer); };
      }, [qualityJob?.id, qualityJob?.status, adoptQualityJob]);

      const refreshAfterQuality = useCallback(async (job) => {
        if (!job || job.status === 'running' || !job.id) return;
        if (String(job.id).startsWith('interrupted:') && !job.kind) return;
        if (qualityRefreshJob.current === job.id) return;
        qualityRefreshJob.current = job.id;
        setQualityRefresh('refreshing'); setQualityRefreshError('');
        try {
          const overview = await request('/refresh', { method: 'POST' });
          if (qualityRefreshJob.current !== job.id) return;
          if (!mountedRef.current) return;
          setData(overview);
          setQualityReloadKey((value) => value + 1);
          setQualityRefresh('done');
        } catch (err) {
          if (qualityRefreshJob.current !== job.id) return;
          qualityRefreshJob.current = '';
          if (!mountedRef.current) return;
          setQualityRefresh('error'); setQualityRefreshError(err?.message || String(err));
        }
      }, []);

      // A finished (or failed) task updates the catalogue and refreshes an open
      // quality panel once; it never cancels a search or moves reader controls.
      useEffect(() => {
        if (!qualityJob || qualityJob.status === 'running') return;
        refreshAfterQuality(qualityJob);
      }, [qualityJob?.id, qualityJob?.status, refreshAfterQuality]);

      const beginQualityTask = useCallback(async (kind, payload = {}) => {
        if (qualityJobRef.current?.status === 'running') {
          setQualityTaskOpen(true);
          throw new Error('已有后台质量任务正在处理，请先等待右下角任务完成后继续。');
        }
        qualityEpoch.current += 1;
        const pendingId = `pending:${Date.now()}`;
        writeImportMarker(QUALITY_ACTIVE_KEY, pendingId);
        let started;
        try {
          const path = kind === 'rollback' ? '/quality-rollback'
            : kind === 'ocr_retry_all' ? '/quality-pending-all'
              : kind === 'ocr_retry' ? '/quality-pending' : '/quality-apply';
          const body = kind === 'rollback' || kind === 'ocr_retry_all' ? {}
            : kind === 'ocr_retry' ? { id: payload.id, action: 'retry_ocr' } : { ruleIds: payload.ruleIds || [] };
          started = await request(path, {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
            timeoutMs: 20000,
          });
        } catch (err) {
          if (err?.status === 409) {
            try {
              const result = await request('/quality-current');
              if (result?.job?.id) {
                const attached = result.job;
                writeImportMarker(QUALITY_DISMISSED_KEY, '');
                writeImportMarker(QUALITY_ACTIVE_KEY, attached.status === 'running' ? attached.id : '');
                qualityRefreshJob.current = '';
                adoptQualityJob(attached); setQualityTaskOpen(true);
                setQualityRefresh('idle'); setQualityRefreshError(''); setQualityOpen(false);
                return;
              }
            } catch { /* surface the original conflict below */ }
          }
          if (readImportMarker(QUALITY_ACTIVE_KEY) === pendingId) writeImportMarker(QUALITY_ACTIVE_KEY, '');
          throw err;
        }
        qualityRefreshJob.current = '';
        writeImportMarker(QUALITY_ACTIVE_KEY, started.id);
        writeImportMarker(QUALITY_DISMISSED_KEY, '');
        adoptQualityJob(started);
        setQualityTaskOpen(true);
        setQualityRefresh('idle'); setQualityRefreshError('');
        setQualityOpen(false);
      }, [adoptQualityJob]);

      const closeQualityTask = () => {
        if (!qualityJob) { setQualityTaskOpen(false); return; }
        if (qualityJob.status === 'running') { setQualityTaskOpen(false); return; }
        dismissQualityTask(qualityJob);
      };
      const retryQualityRefresh = () => {
        if (!qualityJob || qualityJob.status === 'running' || qualityRefresh === 'refreshing') return;
        qualityRefreshJob.current = '';
        refreshAfterQuality(qualityJob);
      };
      const viewQuality = (job = qualityJob) => {
        if (job && job.status !== 'running') dismissQualityTask(job);
        setQualityOpen(true);
      };

      const closeImportTask = () => {
        if (!importJob) { setTaskOpen(false); return; }
        if (importJob.state === 'running') { setTaskOpen(false); return; }
        clearImportTask(importJob);
      };
      const retryImportRefresh = () => {
        if (!importJob || importJob.state === 'running' || importRefresh === 'refreshing') return;
        importRefreshJob.current = '';
        refreshAfterImport(importJob);
      };
      const viewImported = (job) => {
        cancelRemoteSearch(); setSearchMode('keyword'); setSearchResult(null); setSearchError('');
        setCollection(job.collection || 'all'); setDomain('all'); setFormat('all');
        setQuery(''); setSort('newest'); setLimit(PAGE_SIZE);
        clearImportTask(job);
        showToast(job.collection ? `已切换到集合「${job.collection}」并按最近更新排序，方便查看新增内容。` : '已按最近更新排序，方便查看新增内容。');
      };
      const viewImportQuality = () => {
        setQualityOpen(true);
      };
      useEffect(() => () => {
        clearTimeout(toastTimer.current);
        searchSerial.current += 1;
        if (searchAbort.current) searchAbort.current.abort();
      }, []);

      const changeSearchMode = (next) => {
        if (next === searchMode) return;
        if (next !== 'keyword') cancelRemoteSearch();
        else if (searchBusy.current || searchAbort.current) cancelRemoteSearch();
        setSearchMode(next); setSearchResult(null); setSearchError(''); setLimit(PAGE_SIZE);
      };
      const changeQuery = (value) => {
        setQuery(value);
        if (searchMode !== 'keyword') {
          if (searchBusy.current || searchAbort.current) cancelRemoteSearch();
          setSearchResult(null); setSearchError('');
        }
      };
      const submitSearch = async (event) => {
        if (event && typeof event.preventDefault === 'function') event.preventDefault();
        if (searchMode === 'keyword') { setLimit(PAGE_SIZE); return; }
        const text = query.trim();
        if (text === '') { setSearchError('请输入要检索的内容'); return; }
        if (searchBusy.current) return;
        const serial = ++searchSerial.current;
        const controller = new AbortController();
        searchAbort.current = controller;
        searchBusy.current = true;
        setSearching(true); setSearchError(''); setSearchResult(null);
        try {
          const result = await request('/search', {
            method: 'POST', headers: { 'content-type': 'application/json' }, signal: controller.signal,
            body: JSON.stringify({ query: text, mode: searchMode, collection, domain, format, limit: 20 }),
          });
          if (serial !== searchSerial.current) return;
          setSearchResult(result);
        } catch (err) {
          if (serial !== searchSerial.current || err?.name === 'AbortError') return;
          setSearchError(err?.message || String(err));
        } finally {
          if (serial === searchSerial.current) {
            searchAbort.current = null; searchBusy.current = false; setSearching(false);
          }
        }
      };

      const load = useCallback(async () => {
        setError('');
        try {
          const result = await request('/overview');
          setData(result);
          if (result?.metadata) setMetadataState(result.metadata);
          if (result?.autoClassification) setAutoClassificationState(result.autoClassification);
          if (['card', 'list', 'minimal'].includes(result?.preferences?.view)) setView(result.preferences.view);
        }
        catch (err) { setError(err.message || String(err)); }
      }, []);
      useEffect(() => { ensureStyle(); load(); }, [load]);
      const hasData = Boolean(data);
      const metadataActive = Boolean(hasData && metadataState && (metadataState.running || (!metadataState.error && Number(metadataState.pending || 0) > 0)));
      const autoClassificationActive = Boolean(hasData && autoClassificationState && autoClassificationState.available !== false
        && (autoClassificationState.running || (!autoClassificationState.error && Number(autoClassificationState.pending || 0) > 0)));
      useEffect(() => {
        if (!metadataActive) return undefined;
        let disposed = false;
        let timer = null;
        const tick = async () => {
          if (disposed) return;
          try {
            const next = await request('/metadata-status');
            if (disposed) return;
            setMetadataState(next);
            if (next.running || (!next.error && Number(next.pending || 0) > 0)) {
              timer = setTimeout(tick, next.running ? 1200 : 1800);
            } else if (!next.running) {
              await load();
            }
          } catch { if (!disposed) timer = setTimeout(tick, 3000); }
        };
        timer = setTimeout(tick, 800);
        return () => { disposed = true; if (timer) clearTimeout(timer); };
      }, [metadataActive, load]);
      useEffect(() => {
        if (!autoClassificationActive) return undefined;
        let disposed = false;
        let timer = null;
        const tick = async () => {
          if (disposed) return;
          try {
            const next = await request('/auto-classification-status');
            if (disposed) return;
            setAutoClassificationState(next);
            if (next.running || (!next.error && Number(next.pending || 0) > 0)) {
              timer = setTimeout(tick, next.running ? 1200 : 1800);
            } else if (!next.running) {
              await load();
            }
          } catch { if (!disposed) timer = setTimeout(tick, 3000); }
        };
        timer = setTimeout(tick, 800);
        return () => { disposed = true; if (timer) clearTimeout(timer); };
      }, [autoClassificationActive, load]);
      useEffect(() => {
        if (!hasData) return undefined;
        let disposed = false;
        let timer = null;
        const leave = () => {
          fetch(API + '/leave', { method: 'POST', credentials: 'same-origin', keepalive: true }).catch(() => {});
        };
        const heartbeat = async () => {
          if (disposed || document.visibilityState === 'hidden') return;
          if (runtimeBusy.current) { timer = setTimeout(heartbeat, 800); return; }
          runtimeBusy.current = true;
          try {
            const result = await request('/runtime');
            if (!disposed && result?.runtime) {
              setData((previous) => previous ? { ...previous, runtime: applyRuntimeHeartbeat(previous.runtime, result.runtime) } : previous);
            }
          } catch (err) {
            if (!disposed) {
              setData((previous) => previous ? {
                ...previous,
                runtime: { ...(previous.runtime || {}), error: `运行状态刷新失败：${err.message || err}`, checkedAt: new Date().toISOString() },
              } : previous);
            }
          } finally {
            runtimeBusy.current = false;
            if (!disposed) timer = setTimeout(heartbeat, 2500);
          }
        };
        const onVisibility = () => {
          if (document.visibilityState === 'hidden') {
            if (timer) { clearTimeout(timer); timer = null; }
            leave();
          } else {
            if (timer) clearTimeout(timer);
            timer = setTimeout(heartbeat, 0);
            load();
          }
        };
        timer = setTimeout(heartbeat, 400);
        document.addEventListener('visibilitychange', onVisibility);
        return () => {
          disposed = true;
          if (timer) clearTimeout(timer);
          document.removeEventListener('visibilitychange', onVisibility);
          leave();
        };
      }, [hasData, load]);

      const changeView = async (next) => {
        if (viewBusy.current || next === view) return;
        const previous = view;
        viewBusy.current = true; setViewSaving(true); setView(next);
        try {
          const result = await request('/preference', {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ view: next }),
          });
          if (result?.preferences?.view !== next) throw new Error('服务未确认布局偏好');
        } catch (err) {
          setView(previous);
          showToast(`保存布局偏好失败：${err.message || err}`);
        } finally { viewBusy.current = false; setViewSaving(false); }
      };

      const retryMetadata = async (force = false) => {
        if (metadataStarting) return;
        setMetadataStarting(true);
        try {
          const result = await request('/metadata-run', {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ force: Boolean(force) }),
          });
          if (result?.metadata) setMetadataState(result.metadata);
          await load();
          showToast('书目识别已重新运行');
        } catch (err) { showToast(`书目识别失败：${err.message || err}`); }
        finally { setMetadataStarting(false); }
      };
      const retryAutoClassification = async (force = false) => {
        if (autoClassificationStarting) return;
        setAutoClassificationStarting(true);
        try {
          const result = await request('/auto-classification-run', {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ force: Boolean(force) }),
          });
          if (result?.autoClassification) setAutoClassificationState(result.autoClassification);
          await load();
          showToast('本地自动分类已重新运行；把握不够的仍只保留建议');
        } catch (err) { showToast(`本地自动分类失败：${err.message || err}`); }
        finally { setAutoClassificationStarting(false); }
      };
      const applyMetadataOverview = (overview) => {
        if (!overview) return;
        setData(overview);
        if (overview.metadata) setMetadataState(overview.metadata);
        if (overview.autoClassification) setAutoClassificationState(overview.autoClassification);
      };

      const refresh = async () => {
        if (reloading) return;
        setReloading(true);
        cancelRemoteSearch(); setSearchResult(null); setSearchError('');
        try {
          const result = await request('/refresh', { method: 'POST' });
          setData(result);
          if (result?.metadata) setMetadataState(result.metadata);
          if (result?.autoClassification) setAutoClassificationState(result.autoClassification);
          showToast(`目录已刷新 · ${formatNumber(result.totals?.documents)} 篇文档`);
        }
        catch (err) { showToast(`刷新失败：${err.message || err}`); }
        finally { setReloading(false); }
      };

      const openFromCard = useCallback(async (doc) => {
        if (!doc || openingId === doc.id) return;
        if (!doc.hasSource || !doc.sourcePath) { showToast('该文档没有可打开的原始文件'); return; }
        setOpeningId(doc.id);
        try {
          const result = await request('/open', {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: doc.id }),
          });
          showToast(`已在系统默认应用中打开：${result.opened || doc.title}`);
        } catch (err) { showToast(`打开原始文件失败：${err.message || err}`); }
        finally { setOpeningId(null); }
      }, [openingId, showToast]);

      const handleManaged = (result, action) => {
        if (result?.overview) applyMetadataOverview(result.overview);
        cancelRemoteSearch(); setSearchMode('keyword'); setSearchResult(null); setSearchError('');
        setSelectedId(null);
        setDomain('all'); setFormat('all'); setQuery(''); setSort('relevance'); setLimit(PAGE_SIZE);
        if (action === 'moved') {
          setCollection(result.to);
          const suffix = result.index && result.index.updated === false && result.index.error ? `（语义索引更新失败：${result.index.error}）` : '';
          showToast(`已将《${result.title}》移动到集合「${result.to}」${suffix}`);
        } else {
          const stillExists = result?.overview?.collections?.some((item) => item.name === result.from);
          setCollection(stillExists ? result.from : 'all');
          const suffix = result.index && result.index.removed === false && result.index.error ? `（向量清理失败：${result.index.error}）` : '';
          showToast(`已从知识库删除《${result.title}》，原始文件仍保留${suffix}`);
        }
      };

      const docs = useMemo(() => data?.docs ? Object.values(data.docs) : [], [data]);
      const collectionTabs = useMemo(() => {
        if (!data?.collections) return [];
        return [...data.collections].sort((a, b) => (a.name === '文献' ? -1 : b.name === '文献' ? 1 : b.name.localeCompare(a.name, 'zh-CN')));
      }, [data]);
      const domains = useMemo(() => {
        const map = new Map();
        for (const doc of docs) if (collection === 'all' || doc.collection === collection) map.set(doc.domain || '未分类', (map.get(doc.domain || '未分类') || 0) + 1);
        return [...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'));
      }, [docs, collection]);
      const formats = useMemo(() => [...new Set(docs.filter((doc) => collection === 'all' || doc.collection === collection).map((doc) => doc.format).filter(Boolean))].sort(), [docs, collection]);

      useEffect(() => { setLimit(PAGE_SIZE); }, [collection, domain, format, sort, query]);
      useEffect(() => { if (domain !== 'all' && !domains.some(([name]) => name === domain)) setDomain('all'); }, [domains, domain]);
      useEffect(() => { if (format !== 'all' && !formats.includes(format)) setFormat('all'); }, [formats, format]);
      useEffect(() => {
        if (searchMode === 'keyword') return;
        cancelRemoteSearch(); setSearchResult(null); setSearchError('');
      }, [collection, domain, format]);

      const filtered = useMemo(() => {
        const raw = query.trim().toLowerCase();
        const tokens = raw.split(/\s+/).filter(Boolean);
        let rows = docs.filter((doc) => {
          if (collection !== 'all' && doc.collection !== collection) return false;
          if (domain !== 'all' && (doc.domain || '未分类') !== domain) return false;
          if (format !== 'all' && doc.format !== format) return false;
          if (tokens.length === 0) return true;
          const title = (doc.title || '').toLowerCase();
          const abstract = (doc.abstract || '').toLowerCase();
          const tags = (doc.tags || []).join(' ').toLowerCase();
          const path = (doc.sourcePath || doc.id || '').toLowerCase();
          const authors = (Array.isArray(doc.authors) ? doc.authors.join(' ') : '').toLowerCase();
          const originalTitle = (doc.originalTitle || '').toLowerCase();
          const haystack = `${title}\n${originalTitle}\n${authors}\n${doc.year || ''}\n${doc.doi || ''}\n${abstract}\n${tags}\n${doc.domain || ''}\n${path}`;
          return tokens.every((token) => haystack.includes(token));
        });
        if (tokens.length) {
          const scored = rows.map((doc) => {
            const title = (doc.title || '').toLowerCase();
            const abstract = (doc.abstract || '').toLowerCase();
            const tags = (doc.tags || []).join(' ').toLowerCase();
            const domainLow = (doc.domain || '').toLowerCase();
            const authorLow = (Array.isArray(doc.authors) ? doc.authors.join(' ') : '').toLowerCase();
            const doiLow = String(doc.doi || '').toLowerCase();
            const yearLow = String(doc.year || '');
            let score = 0;
            for (const token of tokens) {
              if (title === token) score += 40;
              if (title.includes(token)) score += 22 + Math.min(8, title.split(token).length - 1);
              if (authorLow.includes(token)) score += 14;
              if (doiLow.includes(token)) score += 14;
              if (yearLow === token) score += 8;
              if (tags.includes(token)) score += 8;
              if (domainLow.includes(token)) score += 6;
              if (abstract.includes(token)) score += 4 + Math.min(4, abstract.split(token).length - 1);
            }
            return { doc, score };
          });
          scored.sort((a, b) => sort === 'title' ? (a.doc.title || '').localeCompare(b.doc.title || '', 'zh-CN')
            : sort === 'title_desc' ? (b.doc.title || '').localeCompare(a.doc.title || '', 'zh-CN')
              : sort === 'oldest' ? String(a.doc.updatedAt || '').localeCompare(String(b.doc.updatedAt || ''))
                : sort === 'newest' ? String(b.doc.updatedAt || '').localeCompare(String(a.doc.updatedAt || ''))
                  : b.score - a.score || String(b.doc.updatedAt || '').localeCompare(String(a.doc.updatedAt || '')));
          rows = scored.map((row) => row.doc);
        } else {
          rows.sort((a, b) => sort === 'title' ? (a.title || '').localeCompare(b.title || '', 'zh-CN')
            : sort === 'title_desc' ? (b.title || '').localeCompare(a.title || '', 'zh-CN')
              : sort === 'oldest' ? String(a.updatedAt || '').localeCompare(String(b.updatedAt || ''))
                : String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
        }
        return rows;
      }, [docs, collection, domain, format, query, sort]);
      const keywordHighlightTerms = useMemo(() => queryHighlightTerms(query), [query]);
      const remoteHighlightTerms = useMemo(() => searchResult ? queryHighlightTerms(searchResult.query || query) : [], [searchResult, query]);
      const docsById = useMemo(() => new Map(docs.map((doc) => [doc.id, doc])), [docs]);
      const remoteRows = useMemo(() => {
        if (searchMode === 'keyword' || !searchResult) return [];
        const rows = (searchResult.results || []).flatMap((hit) => {
          const local = docsById.get(hit.id);
          if (!local) return [];
          if (collection !== 'all' && local.collection !== collection) return [];
          if (domain !== 'all' && (local.domain || '未分类') !== domain) return [];
          if (format !== 'all' && local.format !== format) return [];
          const row = {
            ...hit,
            title: local.title, originalTitle: local.originalTitle, authors: local.authors,
            year: local.year, doi: local.doi, metadata: local.metadata,
            collection: local.collection, category: local.category, domain: local.domain,
            classification: local.classification, tags: local.tags, format: local.format,
            pages: local.pages, updatedAt: local.updatedAt, hasSource: local.hasSource,
            sourcePath: local.sourcePath, ocr: local.ocr,
            abstract: String(hit.snippet || '').trim() || hit.abstract || '',
          };
          return [{ ...row, _match_kind: matchKindForDoc(row, remoteHighlightTerms) }];
        });
        if (sort === 'relevance') return rows;
        const compareText = (a, b) => String(a || '').localeCompare(String(b || ''), 'zh-CN');
        const compareDate = (a, b, newest) => {
          const left = String(a.updatedAt || ''); const right = String(b.updatedAt || '');
          if (left === '' && right === '') return compareText(a.title, b.title);
          if (left === '') return 1;
          if (right === '') return -1;
          return (newest ? right.localeCompare(left) : left.localeCompare(right)) || compareText(a.title, b.title);
        };
        return [...rows].sort((a, b) => sort === 'title' ? compareText(a.title, b.title)
          : sort === 'title_desc' ? compareText(b.title, a.title)
            : sort === 'newest' ? compareDate(a, b, true) : compareDate(a, b, false));
      }, [searchMode, searchResult, sort, remoteHighlightTerms, docsById, collection, domain, format]);
      const isRemoteMode = searchMode !== 'keyword';
      const shown = isRemoteMode ? remoteRows : filtered.slice(0, limit);
      const highlightTerms = isRemoteMode ? remoteHighlightTerms : keywordHighlightTerms;
      const hasFilter = collection !== 'all' || domain !== 'all' || format !== 'all' || query.trim() !== '';
      const clearFilters = () => {
        cancelRemoteSearch(); setSearchMode('keyword'); setSearchResult(null); setSearchError('');
        setCollection('all'); setDomain('all'); setFormat('all'); setQuery(''); setSort('relevance');
      };
      const chooseCollection = (name) => { setCollection(name); setDomain('all'); };
      const browseByCollection = (name) => {
        if (!name) return;
        cancelRemoteSearch(); setSearchMode('keyword'); setSearchResult(null); setSearchError('');
        setCollection(name); setDomain('all'); setFormat('all'); setQuery(''); setSort('relevance'); setLimit(PAGE_SIZE);
        showToast(`正在查看集合「${name}」的全部文档`);
      };
      const browseByTag = (doc) => {
        const name = doc.domain || doc.collection;
        if (!name) return;
        cancelRemoteSearch(); setSearchMode('keyword'); setSearchResult(null); setSearchError('');
        if (doc.domain) { setCollection('all'); setDomain(doc.domain); }
        else { setCollection(doc.collection); setDomain('all'); }
        setFormat('all'); setQuery(''); setSort('relevance'); setLimit(PAGE_SIZE);
        showToast(`正在查看标签「${shortDomain(name)}」的全部文档`);
      };
      const totals = data?.totals || {};
      const runtime = data?.runtime || null;
      const index = data?.index || {};
      const indexOk = Number(index.missingCurrentDocuments || 0) === 0 && index.currentDocuments > 0 && Number(totals.indexed || 0) === Number(totals.documents || 0);
      const embedding = runtime?.embedding || {};
      const reranker = runtime?.reranker || {};
      const sourceRate = Number(totals.documents || 0) > 0
        ? Math.round((Number(totals.withSource || 0) / Number(totals.documents)) * 100)
        : 0;

      // The dock lives outside any modal so a recoverable import stays visible
      // even while the catalogue itself is loading or failed to refresh.
      const renderImportDock = () => h(ImportTaskDock, {
        job: importJob, open: taskOpen, notice: importNotice, refresh: importRefresh, refreshError: importRefreshError,
        remoteSearch: searchMode !== 'keyword' && Boolean(searchResult),
        onToggle: () => setTaskOpen((value) => !value), onCollapse: () => setTaskOpen(false), onDismiss: closeImportTask,
        onView: viewImported, onViewQuality: viewImportQuality, onRetry: retryImportRefresh,
      });
      const renderQualityDock = () => h(QualityTaskDock, {
        job: qualityJob, open: qualityTaskOpen, refresh: qualityRefresh, refreshError: qualityRefreshError,
        onToggle: () => setQualityTaskOpen((value) => !value), onCollapse: () => setQualityTaskOpen(false), onDismiss: closeQualityTask,
        onView: viewQuality, onRetry: retryQualityRefresh,
      });
      const renderTaskDocks = () => (importJob || qualityJob)
        ? h('div', { className: 'wl-taskstack' }, renderImportDock(), renderQualityDock()) : null;
      if (error) return h(React.Fragment, null, h('div', { className: 'wl-root' }, h('div', { className: 'wl-shell' },
        h('div', { className: 'wl-runtime wl-runtime-top', role: 'status', 'aria-live': 'polite', 'aria-label': '本地 AI 运行状态' },
          h(RuntimeStatus, { error })),
        h('div', { className: 'wl-errorbox' }, h('h2', null, '知识库暂时无法加载'), h('p', null, error),
          h('button', { type: 'button', className: 'wl-btn primary', onClick: load }, '重试')))), renderTaskDocks());
      if (!data) return h(React.Fragment, null, h('div', { className: 'wl-root' }, h('div', { className: 'wl-shell' },
        h('div', { className: 'wl-runtime wl-runtime-top', role: 'status', 'aria-live': 'polite', 'aria-label': '本地 AI 运行状态' },
          h(RuntimeStatus, { loading: true })),
        h('div', { className: 'wl-status-page' }, h('span', { className: 'wl-spin', style: { width: 20, height: 20 } }), '正在打开工作区知识库…'))), renderTaskDocks());

      const statCards = [
        { label: '知识文档', value: formatNumber(totals.documents), note: `${totals.collections || 0} 个集合 · ${formatBytes(totals.bytes)}` },
        { label: '文献专库', value: formatNumber(totals.literature), note: `${totals.literatureCategories || 0} 个研究方向` },
        { label: '向量片段', value: formatNumber(index.indexedChunks), note: `${index.dimension || '—'} 维 · ${index.maxLength || '—'} tokens` },
        { label: '索引覆盖', value: `${totals.documents ? Math.round((Number(totals.indexed || 0) / Number(totals.documents)) * 100) : 0}%`, note: indexOk ? '全部文档已进入向量索引' : `尚有 ${formatNumber(index.missingCurrentDocuments || 0)} 篇待索引` },
        { label: '正文规模', value: compactNumber(totals.chars), note: `${formatNumber(totals.chars)} 个正文字符` },
        { label: '原文可打开', value: formatNumber(totals.withSource), note: `已映射原始文件 · 占 ${sourceRate}%` },
        { label: '向量占用', value: formatBytes(embedding.vectorBytes), note: `${embedding.provider || '本地向量'} · ${formatNumber(embedding.chunks ?? index.indexedChunks)} 块` },
        { label: '复排候选', value: reranker.candidates ? `前 ${formatNumber(reranker.candidates)}` : '—', note: reranker.enabled && reranker.available ? `${reranker.model} · 最长 ${formatNumber(reranker.maxLength)} tokens` : reranker.enabled ? 'Reranker 未就绪' : 'Reranker 未启用' },
      ];
      let metadataBar = null;
      if (metadataState && Number(metadataState.total || 0) > 0) {
        const pending = Number(metadataState.pending || 0);
        // A finished run needs no chrome: the recognised values are already in the
        // cards, detail view and search. Keep a notice only while it is running,
        // waiting to start, or reporting a failure that the reader can retry.
        const hasNotice = Boolean(metadataState.running || metadataState.error || pending > 0);
        if (hasNotice) {
          let text = `还有 ${formatNumber(pending)} 篇文献等待本地书目识别。`;
          if (metadataState.running) text = `正在本地识别书目信息：${formatNumber(metadataState.processed)} / ${formatNumber(metadataState.total)} 篇。只读取 PDF 印刷页，可继续浏览、搜索和切换页面。`;
          else if (metadataState.error) text = `书目信息识别失败：${metadataState.error}。已保存的显示值和原始资料未受影响，可继续使用知识库。`;
          const icon = metadataState.running ? h('span', { className: 'wl-spin' }) : h(InfoIcon, { size: 14 });
          let action = null;
          if (!metadataState.running) {
            action = h('button', {
              type: 'button', className: 'wl-btn ghost', disabled: metadataStarting,
              onClick: () => retryMetadata(Boolean(metadataState.error)),
            }, metadataStarting ? h('span', { className: 'wl-spin' }) : null,
              metadataStarting ? '正在识别…' : metadataState.error ? '重试识别' : '开始识别');
          }
          metadataBar = h('div', {
            className: `wl-metabanner${metadataState.error ? ' err' : ''}`, role: 'status', 'aria-live': 'polite',
          }, icon, h('span', null, text), action);
        }
      }
      let autoClassificationBar = null;
      if (autoClassificationState && autoClassificationState.available !== false
        && (autoClassificationState.running || autoClassificationState.error || Number(autoClassificationState.pending || 0) > 0)) {
        const pending = Number(autoClassificationState.pending || 0);
        let text = `还有 ${formatNumber(pending)} 篇未归类文献等待本地分类：作者关键词先给意见，再用全文内容向量复核；两项都够确定才会自动归类。`;
        if (autoClassificationState.running) {
          text = `正在本地自动分类未归类文献：已处理 ${formatNumber(autoClassificationState.processed)} / ${formatNumber(autoClassificationState.total)} 篇。目前自动采用 ${formatNumber(autoClassificationState.accepted || 0)} 篇，把握不够的只保留建议。可继续浏览、搜索和切换页面。`;
        } else if (autoClassificationState.error) {
          text = `本地自动分类暂未完成：${autoClassificationState.error}。已保存的归类、原文和检索不受影响；可以先手工归类，或稍后重试。`;
        }
        const icon = autoClassificationState.running ? h('span', { className: 'wl-spin' }) : h(InfoIcon, { size: 14 });
        let action = null;
        if (!autoClassificationState.running) {
          action = h('button', {
            type: 'button', className: 'wl-btn ghost', disabled: autoClassificationStarting,
            onClick: () => retryAutoClassification(Boolean(autoClassificationState.error)),
          }, autoClassificationStarting ? h('span', { className: 'wl-spin' }) : null,
            autoClassificationStarting ? '正在分类…' : autoClassificationState.error ? '重试自动分类' : '开始自动分类');
        }
        autoClassificationBar = h('div', {
          className: `wl-metabanner wl-autobanner${autoClassificationState.error ? ' err' : ''}`, role: 'status', 'aria-live': 'polite',
          'aria-label': '本地自动分类进度',
        }, icon, h('span', null, text), action);
      }

      return h('div', { className: 'wl-root' }, h('div', { className: 'wl-shell' },
        h('header', { className: 'wl-hero' },
          h('div', { className: 'wl-hero-grid' }),
          h('div', { className: 'wl-eyebrow' }, h('span', { className: 'wl-spark' }), 'Workspace Library · 本地知识中枢',
            data.version ? h('span', { className: 'wl-version', title: '当前使用的工作区知识库插件版本' }, `v${data.version}`) : null),
          h('div', { className: 'wl-title-row' },
            h('div', null, h('h1', null, '知识库浏览器'),
              h('p', { className: 'wl-hero-sub' }, '在一个安静的地方，检索、浏览并打开你沉淀下来的文献、手册与研究资料。')),
            h('div', { className: 'wl-hero-actions' },
              h('button', {
                type: 'button', className: 'wl-btn primary wl-refresh wl-hero-action',
                onClick: () => { if (importJob?.state === 'running') setTaskOpen(true); else setImportOpen(true); },
                title: importJob?.state === 'running' ? '后台导入正在进行，点击展开任务卡片' : '从本地文件或文件夹新增知识',
              },
                h('span', { className: 'wl-action-icon', 'aria-hidden': 'true' }, h(PlusIcon, { size: 15 })),
                h('span', { className: 'wl-action-label' }, '新增知识')),
              h('button', {
                type: 'button', className: 'wl-btn ghost wl-classification-manage wl-hero-action',
                title: '新建、改名、删除或合并文献分类；归类只写知识库覆盖层，不改原始文件和磁盘目录',
                onClick: () => setClassificationOpen(true),
              },
                h('span', { className: 'wl-action-icon', 'aria-hidden': 'true' }, h(FolderIcon, { size: 15 })),
                h('span', { className: 'wl-action-label' }, '分类管理')),
              h('button', {
                type: 'button', className: 'wl-btn ghost wl-quality-open wl-hero-action',
                title: '查看全库质量账本：只检查和规范化 Markdown 文本，不动原始 PDF；应用前可预览，应用后可回滚',
                onClick: () => setQualityOpen(true),
              },
                h('span', { className: 'wl-action-icon', 'aria-hidden': 'true' }, h(CheckIcon, { size: 15 })),
                h('span', { className: 'wl-action-label' }, '质量账本'),
                Number(data?.quality?.pending || 0) > 0 ? h('span', { className: 'wl-quality-count' }, formatNumber(data.quality.pending)) : null),
              h('button', {
                type: 'button', className: 'wl-btn ghost wl-detailstoggle wl-hero-action', 'aria-label': '知识详情',
                'aria-expanded': detailsOpen, 'aria-controls': 'wl-knowledge-details',
                title: detailsOpen ? '隐藏知识详情卡片' : '展开知识详情卡片',
                onClick: () => setDetailsOpen((open) => !open),
              },
                h('span', { className: 'wl-action-icon', 'aria-hidden': 'true' }, h(InfoIcon, { size: 15 })),
                h('span', { className: 'wl-action-label' }, '知识详情')))),
          h('div', { className: 'wl-runtime', role: 'status', 'aria-live': 'polite', 'aria-label': '本地 AI 运行状态' },
            h(RuntimeStatus, { runtime, loading: reloading }),
            h('span', { className: 'wl-runtime-pill', title: `目录生成于 ${data.generatedAt || ''}` }, h(CheckIcon, { size: 12 }), `${formatNumber(totals.withSource)} 篇可打开原始文件`))),
        detailsOpen ? h('section', { id: 'wl-knowledge-details', className: 'wl-stats wl-details', 'aria-label': '知识库概览' },
          statCards.map((item) => h('div', { className: 'wl-stat', key: item.label },
            h('div', { className: 'wl-stat-label' }, item.label), h('div', { className: 'wl-stat-value' }, item.value), h('div', { className: 'wl-stat-note' }, item.note)))) : null,
        metadataBar, autoClassificationBar,
        h('section', { className: 'wl-panel wl-discover', 'aria-label': '检索与筛选' },
          h('form', { className: 'wl-searchrow', role: 'search', onSubmit: submitSearch },
            h('div', { className: 'wl-searchbox' }, h(SearchIcon, { size: 19 }),
              h('input', {
                type: 'search', value: query, onChange: (event) => changeQuery(event.target.value),
                placeholder: searchMode === 'keyword' ? '搜索标题、摘要、标签、领域或原始文件名…'
                  : searchMode === 'semantic' ? '用自然语言描述想找的内容，按回车检索…'
                    : '输入关键词或问题，按回车进行混合检索…',
                'aria-label': '搜索知识文档', autoComplete: 'off', spellCheck: false,
              })),
            h('div', { className: 'wl-searchmodes', role: 'group', 'aria-label': '检索模式' },
              [['keyword', '关键词', '本地全文筛选，随输入即时生效'],
                ['semantic', '语义', '本地向量语义检索，自动进行中英双语扩展，输入问题后按回车'],
                ['hybrid', '混合', '关键词、语义与重排融合，自动进行中英双语扩展，输入问题后按回车']].map(([value, label, title]) => h('button', {
                key: value, type: 'button', className: `wl-searchmode${searchMode === value ? ' active' : ''}`,
                'aria-pressed': searchMode === value, title, onClick: () => changeSearchMode(value),
              }, label))),
            h('select', { className: 'wl-select', value: format, onChange: (event) => setFormat(event.target.value), 'aria-label': '按原始格式筛选', title: '原始格式' },
              h('option', { value: 'all' }, '全部格式'), formats.map((name) => h('option', { key: name, value: name }, name))),
            h('select', { className: 'wl-select', value: sort, onChange: (event) => setSort(event.target.value), 'aria-label': '排序方式', title: '排序方式' },
              h('option', { value: 'relevance' }, query.trim() ? '相关度优先' : '最近更新'),
              h('option', { value: 'newest' }, '最近更新'), h('option', { value: 'oldest' }, '最早更新'),
              h('option', { value: 'title' }, '标题升序'), h('option', { value: 'title_desc' }, '标题降序')),
            h('button', {
              type: 'submit', className: 'wl-btn primary wl-searchbtn', disabled: isRemoteMode && (searching || !query.trim()),
              title: searchMode === 'keyword' ? '重置并显示前 36 条筛选结果' : '使用本地模型检索当前筛选范围',
            }, searching ? h('span', { className: 'wl-spin' }) : h(SearchIcon, { size: 15 }), searching ? '检索中…' : '搜索')),
          h('div', { className: 'wl-collectionbar', role: 'tablist', 'aria-label': '知识集合' },
            h('span', { className: 'wl-facet-label' }, '集合'),
            h('button', { type: 'button', role: 'tab', 'aria-selected': collection === 'all', className: `wl-tab${collection === 'all' ? ' active' : ''}`, onClick: () => chooseCollection('all') }, '全部', h('span', { className: 'wl-count' }, formatNumber(totals.documents))),
            collectionTabs.map((item) => h('button', { key: item.name, type: 'button', role: 'tab', 'aria-selected': collection === item.name, className: `wl-tab${collection === item.name ? ' active' : ''}`, onClick: () => chooseCollection(item.name) }, item.name, h('span', { className: 'wl-count' }, formatNumber(item.documents))))),
          collection !== 'all' && domains.length > 1 ? h('div', { className: 'wl-filters' },
            h('div', { className: 'wl-filterline' }, h('span', { className: 'wl-facet-label' }, '领域标签'),
              h('button', { type: 'button', className: `wl-chip${domain === 'all' ? ' active' : ''}`, onClick: () => setDomain('all') }, '全部领域'),
              domains.map(([name, count]) => h('button', { key: name, type: 'button', className: `wl-chip${domain === name ? ' active' : ''}`, onClick: () => setDomain(name), title: `${name} · ${count} 篇` }, shortDomain(name), h('span', { className: 'wl-count' }, count))))): null),
        h('div', { className: 'wl-toolbar' },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
            domain !== 'all' && collection === 'all' ? h('button', {
              type: 'button', className: 'wl-chip active', title: '清除当前标签筛选',
              'aria-label': `清除标签筛选：${shortDomain(domain)}`, onClick: () => setDomain('all'),
            }, `标签：${shortDomain(domain)} ×`) : null,
            h('div', { className: 'wl-result-summary' }, searchMode === 'keyword'
              ? (hasFilter ? ['筛选结果 ', h('strong', { key: 'n' }, formatNumber(filtered.length)), ` 篇（共 ${formatNumber(docs.length)} 篇）`] : [`共 `, h('strong', { key: 'n' }, formatNumber(filtered.length)), ' 篇文档'])
              : searching ? '正在检索…' : searchError ? '检索未完成'
                : searchResult ? [searchResult.mode === 'lexical-fallback' ? '关键词降级' : searchMode === 'semantic' ? '语义检索' : '混合检索', searchResult.mode !== 'lexical-fallback' && searchResult.query_expansion ? ' · 中英双语' : '', ' · 返回 ', h('strong', { key: 'n' }, formatNumber(shown.length)), ` 篇${Number.isFinite(Number(searchResult.took_ms)) ? ` · 用时 ${(Number(searchResult.took_ms) / 1000).toFixed(2)} 秒` : ''}`]
                  : `${searchMode === 'semantic' ? '语义检索' : '混合检索'} · 等待输入`)),
          h('div', { className: 'wl-toolbar-right' },
            hasFilter ? h('button', { type: 'button', className: 'wl-clearbtn', onClick: clearFilters }, '清空搜索与筛选') : null,
            h('div', { className: 'wl-layoutswitcher', role: 'group', 'aria-label': '布局切换' },
              h('button', {
                type: 'button', className: `wl-layoutbtn${view === 'card' ? ' active' : ''}`,
                'aria-pressed': view === 'card', title: '卡片视图', 'aria-label': '卡片视图',
                disabled: viewSaving, onClick: () => changeView('card'),
              }, h(CardViewIcon, { size: 14 }), h('span', null, '卡片')),
              h('button', {
                type: 'button', className: `wl-layoutbtn${view === 'list' ? ' active' : ''}`,
                'aria-pressed': view === 'list', title: '列表视图', 'aria-label': '列表视图',
                disabled: viewSaving, onClick: () => changeView('list'),
              }, h(ListViewIcon, { size: 14 }), h('span', null, '列表')),
              h('button', {
                type: 'button', className: `wl-layoutbtn${view === 'minimal' ? ' active' : ''}`,
                'aria-pressed': view === 'minimal', title: '极简视图', 'aria-label': '极简视图',
                disabled: viewSaving, onClick: () => changeView('minimal'),
              }, h(MinimalViewIcon, { size: 14 }), h('span', null, '极简'))))),
        searchResult && searchResult.warning ? h('div', { className: 'wl-searchwarning', role: 'status' },
          h('strong', null, '检索提示'), h('span', null, searchResult.warning)) : null,
        isRemoteMode && !searchResult ? (
          searching ? h('div', { className: 'wl-searchwait', role: 'status', 'aria-live': 'polite' },
            h('span', { className: 'wl-spin', style: { width: 22, height: 22 } }),
            h('div', null, h('strong', null, '正在使用本地模型检索…'), h('p', null, '语义检索首次需要加载模型，混合检索还会重排候选，请稍候。')))
            : searchError ? h('div', { className: 'wl-searchwait wl-searchfail', role: 'alert' },
              h('strong', null, '检索没有完成'), h('p', null, searchError),
              h('button', { type: 'button', className: 'wl-btn primary', onClick: () => submitSearch() }, '重试'))
              : h('div', { className: 'wl-searchwait wl-searchhint' }, h(SearchIcon, { size: 28 }),
                h('div', null, h('strong', null, `${searchMode === 'semantic' ? '语义检索' : '混合检索'}等待你的问题`),
                  h('p', null, searchMode === 'semantic'
                    ? '输入自然语言问题后按回车或点击搜索。语义检索会在当前集合、标签与格式范围内按语义相似度返回最相关的文档。'
                    : '输入关键词或自然语言问题后按回车或点击搜索。混合检索融合全文关键词、语义相似度与重排结果。')))
        ) : shown.length ? (view === 'list' || view === 'minimal' ? h('div', { className: view === 'minimal' ? 'wl-list wl-list-minimal' : 'wl-list', 'aria-label': view === 'minimal' ? '极简文档列表' : '知识文档列表' }, shown.map((doc) => h(ListRow, {
          key: doc.id, doc, openingId, terms: highlightTerms, onOpen: setSelectedId, onOpenSource: openFromCard, onTag: browseByTag, onCollection: browseByCollection, minimal: view === 'minimal',
        }))) : h('div', { className: 'wl-grid' }, shown.map((doc) => h('article', {
          key: doc.id, className: 'wl-card', tabIndex: 0, role: 'button', 'aria-label': `查看文档详情：${doc.title}`,
          onClick: () => setSelectedId(doc.id),
          onKeyDown: (event) => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); setSelectedId(doc.id); } },
        },
        h('div', { className: 'wl-card-top' },
          h('div', { className: 'wl-card-badges' },
            h('button', {
              type: 'button', className: 'wl-badge wl-badge-btn',
              title: `点击查看标签「${shortDomain(doc.domain || doc.collection)}」的全部文档`, 'aria-label': `搜索相同标签的文档：${shortDomain(doc.domain || doc.collection)}`,
              onClick: (event) => { event.stopPropagation(); browseByTag(doc); },
            }, doc.domain ? shortDomain(doc.domain) : doc.collection),
            h('button', {
              type: 'button', className: 'wl-badge neutral wl-badge-btn',
              title: `点击查看集合「${doc.collection}」的全部文档`, 'aria-label': `搜索相同集合的文档：${doc.collection}`,
              onClick: (event) => { event.stopPropagation(); browseByCollection(doc.collection); },
            }, doc.collection)),
            classificationBadge(doc),
          h(MatchKindBadge, { kind: doc._match_kind })),
        h('h3', null, renderHighlightedText(doc.title, highlightTerms)),
        bibliographicSummary(doc),
        (() => {
          const tags = keywordTags(doc, 5);
          return tags.length ? h('div', { className: 'wl-tags', role: 'list', 'aria-label': '文档标签' }, tags.map((tag) => h('span', { key: tag, className: 'wl-tag', role: 'listitem' }, tag))) : null;
        })(),
        h('p', { className: 'wl-abstract' }, renderHighlightedText(doc.abstract || '该文档暂无摘要节录，点击可查看正文预览。', highlightTerms)),
        h(EvidenceDetails, { evidence: doc.evidence, context: doc.evidence_context, match: doc.evidence_match, supporting: doc.supporting_evidence }),
        h('div', { className: 'wl-card-foot' },
          h('span', { className: 'wl-card-meta' }, doc.format || 'Markdown', doc.pages ? h(React.Fragment, null, h('span', { className: 'wl-sep' }, '·'), `${doc.pages} 页`) : null, h('span', { className: 'wl-sep' }, '·'), formatTime(doc.updatedAt), doc.ocr && !String(doc.format || '').includes('OCR') ? h(React.Fragment, null, h('span', { className: 'wl-sep' }, '·'), 'OCR') : null),
          doc.hasSource ? h('button', {
            type: 'button', className: 'wl-arrow', title: '打开原始文件', 'aria-label': `打开原始文件：${doc.title}`,
            disabled: openingId === doc.id,
            onClick: (event) => { event.stopPropagation(); openFromCard(doc); },
          }, h(ExternalIcon, { size: 14 })) : null))))) :
          isRemoteMode ? h('div', { className: 'wl-empty wl-search-empty' }, h(SearchIcon, { size: 34, style: { opacity: 0.48, marginBottom: 10 } }),
            h('strong', null, `${searchMode === 'semantic' ? '语义检索' : '混合检索'}没有找到相关文档`),
            h('p', null, '可以换一种表述、放宽筛选条件，或切换到关键词检索。'),
            h('button', { type: 'button', className: 'wl-btn primary', onClick: () => { cancelRemoteSearch(); setSearchMode('keyword'); setSearchResult(null); setSearchError(''); } }, '切回关键词检索'))
            : h(EmptyState, { onClear: clearFilters })
        , searchMode === 'keyword' && shown.length < filtered.length ? h('div', { className: 'wl-sentinel' },
          h('button', { type: 'button', className: 'wl-btn wl-loadmore', onClick: () => setLimit((value) => value + PAGE_SIZE) }, `再显示 ${Math.min(PAGE_SIZE, filtered.length - shown.length)} 篇`, h('span', { className: 'wl-count' }, `${shown.length} / ${filtered.length}`))) : null,
        h('footer', { className: 'wl-footer' }, `工作区 Markdown 知识库 · 本地优先 · ${formatNumber(totals.documents)} 篇文档 · ${formatNumber(index.indexedChunks)} 个向量片段`),
        selectedId ? h(DocumentModal, {
          id: selectedId, collections: collectionTabs, categories: data?.classification?.categories || [],
          onClose: () => setSelectedId(null),
          onManaged: handleManaged, onMetadataUpdated: applyMetadataOverview,
        }) : null,
        classificationOpen ? h(ClassificationManager, {
          data, onClose: () => setClassificationOpen(false), onChanged: applyMetadataOverview,
        }) : null,
        qualityOpen ? h(QualityPanel, {
          onClose: () => setQualityOpen(false), job: qualityJob, reloadKey: qualityReloadKey,
          onApply: (ruleIds) => beginQualityTask('apply', { ruleIds }), onRollback: () => beginQualityTask('rollback', {}),
          onRetryOcr: (item) => beginQualityTask('ocr_retry', { id: item.id }),
          onRetryOcrAll: () => beginQualityTask('ocr_retry_all', {}),
        }) : null,
        importOpen ? h(ImportDialog, { collections: collectionTabs, onClose: () => setImportOpen(false), onStart: beginImport }) : null,
        renderTaskDocks(),
        toast ? h('div', { className: 'wl-toast', role: 'status' }, toast) : null));
    }

    ensureStyle();
    return {
      name: 'dsh-workspace-library',
      inject: ['slots'],
      __test: { runtimePills, applyRuntimeHeartbeat, queryHighlightTerms, highlightSegments, renderHighlightedText, matchKindForDoc, importSummaryParts, importOutcome, importProgress, ImportTaskDock, QualityTaskDock },
      apply(ctx) {
        ensureStyle();
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist', id: 'workspace-library', order: 24, label: () => '知识库',
        }, SidebarIcon));
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'workspace-library' }, KnowledgeBrowser));
      },
    };
  },
});
