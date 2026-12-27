/**
 * How everything looks that a shop shows. A form has the font, size and colour of the page,
 * and only its button the shop's colour. A bar has that colour all over. A pop-up gets the
 * colours of the page from the script, and is black on white where the page doesn't say.
 */
export const CSS = `
.spcnd-m{box-sizing:border-box;max-width:32rem;line-height:1.5;text-align:start;overflow-wrap:anywhere}
.spcnd-m p,.spcnd-m label,.spcnd-m small{display:block;margin:0 0 .5rem;color:inherit;font-size:1em;font-weight:inherit}
.spcnd-m .spcnd-m-title{font-size:1.25em;font-weight:700}
.spcnd-m .spcnd-m-row{display:flex;flex-wrap:wrap;gap:.5rem;margin:0 0 .5rem}
.spcnd-m input,.spcnd-m button,.spcnd-m-button{box-sizing:border-box;min-height:2.75rem;margin:0;border:1px solid;border-radius:.375rem;color:inherit;font:inherit;font-size:max(1em,16px)}
.spcnd-m input{flex:1 1 12rem;width:auto;min-width:0;padding:.5rem .75rem;background:none}
.spcnd-m button,.spcnd-m-button{padding:.5rem 1.25rem;background:var(--spcnd-m-main);font-weight:600;cursor:pointer}
.spcnd-m-button{display:inline-block;text-decoration:none;line-height:1.75}
.spcnd-m button span,.spcnd-m-button span{color:var(--spcnd-m-on-main)}
.spcnd-m :focus-visible{outline:3px solid;outline-offset:2px}
.spcnd-m:focus{outline:none}
.spcnd-m [role=alert]{font-weight:600}
.spcnd-m [role=alert]:empty{display:none}
.spcnd-m small{font-size:.875em}
.spcnd-m strong{display:inline-block;margin:0 0 .5rem;padding:.5rem .75rem;border:2px dashed;border-radius:.375rem;user-select:all}
.spcnd-m-tick{display:flex;gap:.625rem;align-items:flex-start;margin:.75rem 0;color:inherit;font-size:1em;line-height:1.5;text-align:start;cursor:pointer}
.spcnd-m-tick input{flex:none;width:1.5rem;height:1.5rem;margin:0}
.spcnd-m-trap{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
.spcnd-m-bar{box-sizing:border-box;display:flex;align-items:center;justify-content:center;gap:.25rem 1rem;min-height:3rem;padding:.125rem 1rem;background:var(--spcnd-m-main);color:var(--spcnd-m-on-main);line-height:1.4;overflow-wrap:anywhere}
.spcnd-m-bar p{margin:0;padding:.5rem 0;color:inherit;font-size:1em;text-align:center}
.spcnd-m-bar a{color:inherit;font-weight:600;text-decoration:underline}
.spcnd-m-close{flex:none;min-width:2.75rem;min-height:2.75rem;margin:0;padding:.25rem .5rem;border:0;background:none;color:inherit;font:inherit;text-decoration:underline;cursor:pointer}
.spcnd-m-bar :focus-visible,.spcnd-m-close:focus-visible{outline:3px solid;outline-offset:-3px}
.spcnd-m-below{position:fixed;inset:auto 0 0;z-index:10}
.spcnd-m-below .spcnd-m-bar{padding-bottom:max(.125rem,env(safe-area-inset-bottom))}
:root:has(.spcnd-m-below){padding-bottom:var(--spcnd-m-below);scroll-padding-bottom:var(--spcnd-m-below)}
.spcnd-m-panel{box-sizing:border-box;position:fixed;inset:auto 0 0;z-index:11;width:auto;max-width:none;max-height:33vh;max-height:33svh;margin:0;padding:0;overflow:auto;border:0;background:Canvas;color:CanvasText;box-shadow:0 0 0 1px color-mix(in srgb,currentColor 25%,transparent),0 .5rem 2rem #0004}
.spcnd-m-inside{padding:.5rem 1rem max(.5rem,env(safe-area-inset-bottom))}
.spcnd-m-inside>.spcnd-m-close{float:inline-end;margin:-.5rem -.5rem 0 .5rem}
.spcnd-m-inside input{flex-basis:9rem}
dialog.spcnd-m-panel{inset:0;width:min(28rem,100% - 2rem);height:fit-content;max-height:calc(100% - 2rem);margin:auto;border-radius:.75rem}
dialog.spcnd-m-panel::backdrop{background:#0008}
@media(min-width:48rem){.spcnd-m-inside{padding:1.25rem}aside.spcnd-m-panel{inset:auto 1rem 1rem auto;width:24rem;max-height:calc(100vh - 2rem);border-radius:.75rem}.spcnd-m-below~.spcnd-m-over .spcnd-m-panel{margin-bottom:var(--spcnd-m-below)}}
@media(prefers-reduced-motion:no-preference){.spcnd-m-panel{animation:spcnd-m-in .25s ease-out}@keyframes spcnd-m-in{from{opacity:0;transform:translateY(1rem)}}}
@media(max-width:47.99rem){.spcnd-m-computer{display:none}}
@media(min-width:48rem){.spcnd-m-phone{display:none}}
`.trim();
