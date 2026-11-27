/** A fixed bootstrap runs inside the opaque iframe; no Host callbacks enter its document. */
import { decodeText, encodeText } from './bytes.ts'

/** One statically declared local script or stylesheet, already read under the source file's authority. */
export interface HtmlAsset {
  readonly kind: 'script' | 'stylesheet'
  /** Original HTML attribute, not a Host absolute path. */
  readonly reference: string
  readonly data: Uint8Array<ArrayBuffer>
}

/** Complete bytes for one document; dependencies are finite and never requested by iframe messages. */
export interface HtmlBundle {
  readonly data: Uint8Array<ArrayBuffer>
  readonly assets: readonly HtmlAsset[]
}

/**
 * Build the outer iframe document. Its resource URLs are created inside the sandbox,
 * because that opaque origin cannot load resource URLs created by the parent.
 * @param bundle - complete HTML bytes and optional static dependencies.
 * @returns bootstrap HTML; invalid UTF-8 throws before navigation.
 */
export function createHtmlDocument(bundle: HtmlBundle): string {
  const payload = encodeText(JSON.stringify({
    html: decodeText(bundle.data),
    assets: bundle.assets.map(asset => ({ kind: asset.kind, reference: asset.reference, text: decodeText(asset.data) })),
  }))
  return `<!doctype html><meta charset="utf-8"><script>(()=>{
const bytes=data=>Uint8Array.from(atob(data),character=>character.charCodeAt(0));
const text=data=>new TextDecoder('utf-8',{fatal:true}).decode(bytes(data));
const bundle=JSON.parse(text("${payload}"));
let html=bundle.html;
if(bundle.assets.length){
  const parsed=new DOMParser().parseFromString(html,'text/html');
  for(const asset of bundle.assets){
    const script=asset.kind==='script';
    const url=URL.createObjectURL(new Blob([asset.text],{type:script?'application/javascript':'text/css'}));
    const attribute=script?'src':'href';
    for(const element of parsed.querySelectorAll(script?'script[src]':'link[rel~="stylesheet" i][href]')){
      if(element.getAttribute(attribute)===asset.reference)element.setAttribute(attribute,url);
    }
  }
  html='<!doctype html>'+parsed.documentElement.outerHTML;
}
document.open();document.write(html);document.close();
if(typeof parent!=='undefined'){
  const sendQuote=()=>{
    try{
      const selection=getSelection();
      const text=selection?selection.toString().trim():'';
      if(!text){parent.postMessage({dshQuote:true,text:'',rects:[]},'*');return}
      const rects=Array.from(selection.getRangeAt(0).getClientRects()).slice(0,20)
        .map(rect=>({left:rect.left,top:rect.top,right:rect.right,bottom:rect.bottom}));
      parent.postMessage({dshQuote:true,text:text.slice(0,20000),rects},'*');
    }catch{parent.postMessage({dshQuote:true,text:'',rects:[]},'*')}
  };
  let quoteTimer;
  const scheduleQuote=()=>{clearTimeout(quoteTimer);quoteTimer=setTimeout(sendQuote,30)};
  addEventListener('selectionchange',scheduleQuote);
  addEventListener('scroll',scheduleQuote,true);
  addEventListener('resize',scheduleQuote);
}
})()</script>`
}
