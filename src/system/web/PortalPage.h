#pragma once

// The page a phone or computer shows by itself after joining the ECU Wi-Fi.
// Complete in one reply and sent straight from flash: the small sign-in window
// must not start live readings or load further files.
static constexpr char PORTAL_PAGE[] = R"page(<!DOCTYPE html><html lang=en><head><meta charset=utf-8>
<meta name=viewport content="width=device-width,initial-scale=1"><title>OpenTurbine</title><style>
:root{--b:#101012;--s:#17171a;--l:#313135;--t:#f5f5f7;--d:#a0a0a8;--a:#ee7620}
@media(prefers-color-scheme:light){:root{--b:#f4f3f0;--s:#fff;--l:#d9d6cf;--t:#1b1917;--d:#625d56;--a:#b9500b}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:1.2rem;background:var(--b);color:var(--t);font:1rem/1.5 system-ui,-apple-system,sans-serif}
main{width:100%;max-width:25rem}h1{font-size:1.7rem;line-height:1.2;margin:0 0 .3rem}p{margin:0;color:var(--d)}
b{color:var(--t)}.up{color:#33cf7a;font-weight:600;margin-bottom:1.1rem}@media(prefers-color-scheme:light){.up{color:#167a43}}
a{display:block;margin:1.5rem 0;padding:.95rem;border-radius:9px;background:var(--a);color:#101012;text-align:center;text-decoration:none;font-weight:700;font-size:1.08rem}
@media(prefers-color-scheme:light){a{color:#fff}}section{background:var(--s);border:1px solid var(--l);border-radius:12px;padding:1rem 1.1rem}
h2{font-size:1rem;margin:0 0 .5rem}ol{margin:0 0 .7rem;padding-left:1.3rem}li{margin:.25rem 0}
</style></head><body><main><p class=up>&#9679; Connected to the ECU</p><h1>OpenTurbine</h1><p>The control pages for your engine.</p>
<a href="http://192.168.4.1/">Open the Dashboard</a>
<section id=i hidden><h2>To use Safari</h2><ol><li>Tap <b>&#10003;</b> or <b>Done</b> at the top of this window.</li>
<li>Open Safari and go to <b>192.168.4.1</b></li></ol><p>If you only see <b>&#10005;</b> or <b>Cancel</b>, stay in this window. Closing it disconnects the Wi-Fi.</p></section>
<section id=o><p>You can also open <b>192.168.4.1</b> in your browser.</p></section></main>
<script>if(/iP(hone|ad|od)/.test(navigator.userAgent)||navigator.maxTouchPoints>1&&/Mac/.test(navigator.userAgent)){i.hidden=false;o.hidden=true;if(!location.search)setTimeout(function(){location.replace('/portal?ready')},800)}</script></body></html>)page";
