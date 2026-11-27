// Public sale catalogue only. Procurement discounts do not belong in this file.
export const usdToCny = 7.3;
const specs = [
  ['Seedance2.0-mini-N16',0.34,['480p','720p'],23,14],
  ['Seedance2.0-fast-N16',0.44,['480p','720p'],37,22],
  ['Seedance2.0-N16',0.68,['480p','720p','1080p'],46,28],
  ['Seedance2.5-N16',0.74,['480p','720p','1080p'],70,42],
];
export function makeCatalogue() {
  return {
    currency:'CNY',unit:'million_tokens',usd_to_cny:usdToCny,enabled:false,
    models:specs.map(([model,discount,resolutions,noVideo,withVideo])=>{
      const prices={},branches=[];
      for(const resolution of resolutions) {
        let nv=noVideo,rv=withVideo;
        if(resolution==='1080p'){nv=model==='Seedance2.5-N16'?77:51;rv=model==='Seedance2.5-N16'?46:31;}
        prices[resolution]={no_reference_video:Number((nv*discount).toFixed(2)),with_reference_video:Number((rv*discount).toFixed(2))};
        for(const video of ['yes','no']) {
          const amount=prices[resolution][video==='yes'?'with_reference_video':'no_reference_video'];
          branches.push({condition:`u("resolution") == "${resolution}" && u("has_reference_video") == "${video}"`,price:(amount/usdToCny).toPrecision(17),name:resolution+'-'+(video==='yes'?'reference':'plain')});
        }
      }
      const expression=branches.map((b,i)=>(i<branches.length-1?b.condition+' ? ':'')+`tier("${b.name}", u("output_tokens") * ${b.price} / 1000000)`).join(' : ');
      return {model,discount,tags:`视频,${Number((discount*10).toFixed(2))}折`,groups:['video_stable'],enabled:false,plugin:'n16-video',billing_mode:'tiered_expr',expression,
        prices_cny_per_million:prices,
        // Display estimate: 480p, 1:1 (640x640), 24fps, no reference video.
        description:`最低约 ¥${(prices['480p'].no_reference_video*640*640*24/1024/1000000).toFixed(4)}/s 起`,
      };
    }),
  };
}
