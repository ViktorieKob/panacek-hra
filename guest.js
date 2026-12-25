(()=>{
 const get=window.fetch.bind(window);
 window.fetch=async(input,init={})=>{
   const url=new URL(input instanceof Request?input.url:input,location.href);
   if(url.origin==='https://hgvyyoghbbharjleezsd.supabase.co' && ['/auth/v1/token','/auth/v1/user','/auth/v1/signup','/auth/v1/logout','/rest/v1/game_saves','/rest/v1/rpc/save_game_rating'].includes(url.pathname))
     return get(input,{...init,credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'});
   if(url.origin===location.origin && url.pathname.startsWith('/panacek-hra/') && (init.method||input.method||'GET')==='GET')return get(input,init);
   if(url.origin===location.origin && url.pathname==='/hra/api/releases' && !url.searchParams.has('tutorial')){
     const world=url.searchParams.get('world'),slot=url.searchParams.get('slot')
     const list=world==='all'
     if(!list && ![world,slot].every(s=>/^(10|[1-9])$/.test(s)))return new Response(null,{status:404})
     const query=list?'select=world,slot,name,level_id,revision&order=world,slot':
       'select=id:level_id,name,level,revision,world,slot&world=eq.'+world+'&slot=eq.'+slot
     const response=await get('https://hgvyyoghbbharjleezsd.supabase.co/rest/v1/map_releases?'+query,
       {headers:{apikey:'sb_publishable_rW6Lj-Z98gGednMnbMy1Yg_cPqZT4n6'},credentials:'omit',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(9000)})
     if(!response.ok||list)return response
     const [item]=await response.json()
     return item?Response.json(item):new Response(null,{status:404})
   }
   return Response.json({error:'Offline demo'},{status:404});
 };
})();
