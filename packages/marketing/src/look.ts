/**
 * How everything looks that a shop shows. A form has the font, size and colour of the page,
 * and only its button the shop's colour. A bar has that colour all over.
 */
export const CSS = `
.spcnd-m{box-sizing:border-box;max-width:32rem;line-height:1.5;text-align:start;overflow-wrap:anywhere}
.spcnd-m p,.spcnd-m label,.spcnd-m small{display:block;margin:0 0 .5rem;color:inherit;font-size:1em;font-weight:inherit}
.spcnd-m .spcnd-m-title{font-size:1.25em;font-weight:700}
.spcnd-m .spcnd-m-row{display:flex;flex-wrap:wrap;gap:.5rem;margin:0 0 .5rem}
.spcnd-m input,.spcnd-m button{box-sizing:border-box;min-height:2.75rem;margin:0;border:1px solid;border-radius:.375rem;color:inherit;font:inherit;font-size:max(1em,16px)}
.spcnd-m input{flex:1 1 12rem;width:auto;min-width:0;padding:.5rem .75rem;background:none}
.spcnd-m button{padding:.5rem 1.25rem;background:var(--spcnd-m-main);font-weight:600;cursor:pointer}
.spcnd-m button span{color:var(--spcnd-m-on-main)}
.spcnd-m :focus-visible{outline:3px solid;outline-offset:2px}
.spcnd-m:focus{outline:none}
.spcnd-m [role=alert]{font-weight:600}
.spcnd-m [role=alert]:empty{display:none}
.spcnd-m small{font-size:.875em}
.spcnd-m strong{display:inline-block;margin:0 0 .5rem;padding:.5rem .75rem;border:2px dashed;border-radius:.375rem;user-select:all}
.spcnd-m-trap{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
.spcnd-m-bar{box-sizing:border-box;display:flex;align-items:center;justify-content:center;gap:.25rem 1rem;min-height:3rem;padding:.125rem 1rem;background:var(--spcnd-m-main);color:var(--spcnd-m-on-main);line-height:1.4;overflow-wrap:anywhere}
.spcnd-m-bar p{margin:0;padding:.5rem 0;color:inherit;font-size:1em;text-align:center}
.spcnd-m-bar a{color:inherit;font-weight:600;text-decoration:underline}
.spcnd-m-bar button{flex:none;min-width:2.75rem;min-height:2.75rem;margin:0;padding:.25rem .5rem;border:0;background:none;color:inherit;font:inherit;text-decoration:underline;cursor:pointer}
.spcnd-m-bar :focus-visible{outline:3px solid;outline-offset:-3px}
.spcnd-m-below{position:fixed;inset:auto 0 0;z-index:10}
.spcnd-m-below .spcnd-m-bar{padding-bottom:max(.125rem,env(safe-area-inset-bottom))}
@media(max-width:47.99rem){.spcnd-m-computer{display:none}}
@media(min-width:48rem){.spcnd-m-phone{display:none}}
`.trim();
