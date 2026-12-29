"use strict";

const gameAccount=(()=>{
  let memory=null;
  const guestProfileKey="stiny-guest-profile-v1";
  const checkpointPrefix="stiny-checkpoint-v1:";
  // Session identity is independent from token rotation. A fresh login receives
  // a new generation even when it uses the same player ID.
  let lastStored=storedSessionRaw(),session=parseStored(lastStored),epoch=0,authIntent=0;
  let refresh;
  function storedSessionRaw(){return memory;}
  function parseStored(raw){
    try{
      const data=JSON.parse(raw);
      return data&&typeof data.id==="string"&&typeof data.token==="string"&&
        typeof data.refresh==="string"&&Number.isFinite(data.expires)?data:null;
    }catch{return null;}
  }
  const sessionTag=value=>value?value.generation??"legacy:"+value.id:null;
  function setMemory(value){
    const changed=session?.id!==value?.id||sessionTag(session)!==sessionTag(value);
    session=value;
    if(changed){epoch++;authIntent++;linkConfirmation=null;}
    return changed;
  }
  function syncStored(){
    const raw=storedSessionRaw();
    if(raw===undefined||raw===lastStored)return;
    lastStored=raw;
    if(setMemory(parseStored(raw)))window.dispatchEvent(new Event("game-account-change"));
  }
  function scope(){syncStored();return Object.freeze({id:session?.id??null,epoch});}
  function current(context){syncStored();return Boolean(context)&&context.id===(session?.id??null)&&context.epoch===epoch;}
  function assertScope(context){
    if(!current(context))throw Object.assign(new Error("Přihlášený účet se změnil."),{code:"ACCOUNT_CHANGED"});
  }
  let config;
  let callbackStatus="",linkConfirmation=null,recoveryToken=null;
  const chatAttemptKey="stiny-chatgpt-attempt-v1";
  const verifierKey="stiny-account-pkce-v1";
  config={url:'https://hgvyyoghbbharjleezsd.supabase.co',key:'sb_publishable_rW6Lj-Z98gGednMnbMy1Yg_cPqZT4n6',providers:[],password:true,chatgpt:false,recovery:false};
  const ready=Promise.resolve();
  async function chatAccount(action,identityTag,context=scope()){
    assertScope(context);
    const headers={};
    if(action&&action!=="login"){
      const token=await accessToken(context);
      assertScope(context);
      if(!token)throw new Error("Herní účet vyžaduje přihlášení.");
      headers.Authorization="Bearer "+token;
    }
    if(action)headers["Content-Type"]="application/json";
    const result=await fetch("/hra/api/account-chatgpt",{
      method:action?"POST":"GET",headers,cache:"no-store",
      body:action?JSON.stringify({action,identityTag}):undefined,signal:AbortSignal.timeout(22000)
    });
    if(!result.ok)throw Object.assign(new Error("Operace s ChatGPT se nezdařila."),{status:result.status});
    const data=await result.json();assertScope(context);return data;
  }
  async function signIn(provider){
    const context=scope(),playerId=context.id;
    const bytes=crypto.getRandomValues(new Uint8Array(32));
    const base64url=value=>btoa(String.fromCharCode(...value)).replaceAll("+","-").replaceAll("/","_").replace(/=+$/,"");
    const verifier=base64url(bytes);
    const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(verifier));
    const query=new URLSearchParams({
      provider,redirect_to:location.origin+"/hra/",
      code_challenge:base64url(new Uint8Array(digest)),code_challenge_method:"s256"
    });
    let target=new URL("/auth/v1/authorize?"+query,config.url);
    if(playerId){
      query.set("skip_http_redirect","true");
      const token=await accessToken(context);assertScope(context);
      const data=await request("/auth/v1/user/identities/authorize?"+query,{token});
      assertScope(context);
      target=new URL(data.url);
      if(target.protocol!=="https:")throw new Error("Neplatná adresa přihlášení.");
    }
    assertScope(context);
    sessionStorage.setItem(verifierKey,JSON.stringify({verifier,playerId,generation:sessionTag(session)}));
    location.assign(target);
  }
  async function credentialRequest({action,email,password,nickname}){
    if(action==="login")return request("/auth/v1/token?grant_type=password",{method:"POST",body:{email,password}});
    if(action!=="register")throw Error("Nepodporováno");
    const result=await request("/auth/v1/signup",{method:"POST",body:{email,password,data:{display_name:nickname}}});
    if(!result?.access_token)throw Object.assign(Error("Potvrzení adresy"),{code:"CONFIRM_MAIL"});
    return result;
  }
  async function credentials(action,email,password,nickname){
    const context=scope(),intent=++authIntent;
    let data;
    try{data=await credentialRequest({action,email,password,nickname});}catch(error){assertScope(context);if(intent!==authIntent)throw Object.assign(new Error("Přihlášení bylo nahrazeno novějším pokusem."),{code:"ACCOUNT_CHANGED"});throw error;}
    assertScope(context);
    if(intent!==authIntent)throw Object.assign(new Error("Přihlášení bylo nahrazeno novějším pokusem."),{code:"ACCOUNT_CHANGED"});
    acceptSession(data,"password",email,context);
    return Object.freeze({id:session?.id??null,epoch});
  }
  function read(key){
    try{return JSON.parse(localStorage.getItem(key));}catch{return null;}
  }
  function saveSession(value){
    memory=lastStored=value?JSON.stringify(value):null;setMemory(value);return true;
  }
  function acceptSession(data,method=session?.method??"password",email,context=scope(),rotating=false){
    assertScope(context);
    if(!data?.user?.id||typeof data.access_token!=="string"||typeof data.refresh_token!=="string"||!Number.isFinite(data.expires_in)||
       rotating&&data.user.id!==context.id)throw new Error("Neplatná odpověď přihlášení.");
    const same=data.user.id===session?.id;
    saveSession({
      token:data.access_token,refresh:data.refresh_token,
      expires:Date.now()+data.expires_in*1000,
      id:data.user.id,generation:rotating?sessionTag(session):crypto.randomUUID(),method,
      name:data.user.user_metadata?.display_name??(same?session?.name:undefined),
      email:email??(same?session.email:undefined)
    });
  }
  const autoKey="ps-hra-manager-v1";
  function removeAuto(){try{localStorage.removeItem(autoKey)}catch{}}
  async function signOut(){
    removeAuto();
    const username=document.getElementById("change-username");
    if(username){username.value="";username.disabled=true;}
    const opt=document.getElementById("player-auto");
    if(opt)opt.checked=false;
    const context=scope(),token=session?.token;
    // Invalidate queued requests BEFORE the network can block or refresh.
    authIntent++;
    const cleared=saveSession(null);
    for(const key of [chatAttemptKey,verifierKey])try{sessionStorage.removeItem(key);}catch{}
    window.dispatchEvent(new Event("game-account-change"));
    if(token&&config?.key)await request("/auth/v1/logout?scope=local",{method:"POST",token}).catch(()=>{});
    return {cleared,previous:context};
  }
  async function request(path,{method="GET",body,token,prefer}={}){
    const headers={apikey:config.key};
    if(token)headers.Authorization="Bearer "+token;
    if(body!==undefined)headers["Content-Type"]="application/json";
    if(prefer)headers.Prefer=prefer;
    const response=await fetch(config.url+path,{
      method,headers,cache:"no-store",signal:AbortSignal.timeout(8000),
      body:body===undefined?undefined:JSON.stringify(body)
    });
    if(!response.ok)throw Object.assign(new Error("Operace s herním účtem selhala."),{status:response.status});
    const raw=await response.text();
    return raw?JSON.parse(raw):null;
  }
  async function accessToken(context=scope()){
    assertScope(context);
    if(!context.id)return null;
    if(!config?.key)throw new Error("Účet je dočasně nedostupný.");
    if(session.expires>Date.now()+60000)return session.token;
    if(refresh?.epoch===context.epoch)return refresh.promise;
    const flight={epoch:context.epoch};
    const rotate=async()=>{
      assertScope(context);
      if(session.expires>Date.now()+60000)return session.token;
      // Another tab can rotate the same session token; retry only with its
      // confirmed replacement, never with the identity of a different login.
      for(let attempt=0;attempt<2;attempt++){
        assertScope(context);
        const previous=session.refresh;
        let data;
        try{
          data=await request("/auth/v1/token?grant_type=refresh_token",{method:"POST",body:{refresh_token:previous}});
        }catch(error){
          assertScope(context);
          if(previous===session.refresh)throw error;
          if(session.expires>Date.now()+60000)return session.token;
          continue;
        }
        if(!current(context)){
          // A refresh that completes after logout must not revive the client.
          // Revoke its own stale session token on a best-effort basis.
          if(data?.user?.id===context.id&&typeof data.access_token==="string")
            void request("/auth/v1/logout?scope=local",{method:"POST",token:data.access_token}).catch(()=>{});
          assertScope(context);
        }
        if(data?.user?.id!==context.id)throw new Error("Obnovení vrátilo jiný účet.");
        if(previous!==session.refresh){
          if(session.expires>Date.now()+60000)return session.token;
          continue;
        }
        acceptSession(data,session.method,undefined,context,true);
        return session.token;
      }
      throw new Error("Relaci se nepodařilo obnovit. Zkus to znovu.");
    };
    const lockName="stiny-account-refresh:"+context.id+":"+sessionTag(session);
    const locks=typeof navigator!=="undefined"?navigator.locks:null;
    flight.promise=(locks?.request?locks.request(lockName,rotate):rotate()).finally(()=>{if(refresh===flight)refresh=null;});
    refresh=flight;
    return flight.promise;
  }
  async function cloud(path,options,context=scope()){
    const token=await accessToken(context);
    assertScope(context);
    if(!token)throw new Error("Herní účet vyžaduje přihlášení.");
    let data;
    try{
      data=await request("/rest/v1/"+path,{...options,token});
    }catch(error){
      // Only retry an explicit authentication rejection, never an uncertain write.
      if(error.status!==401)throw error;
      assertScope(context);
      if(session.token===token)session.expires=0;
      const renewed=await accessToken(context);
      assertScope(context);
      data=await request("/rest/v1/"+path,{...options,token:renewed});
    }
    assertScope(context);return data;
  }
  async function lookup(key,context=scope()){
    const query=new URLSearchParams({player_id:"eq."+context.id,save_key:"eq."+key,select:"value"});
    const rows=await cloud("game_saves?"+query,undefined,context);
    return rows[0]??null;
  }
  const insert=(save_key,value,replace=true,context=scope())=>cloud("game_saves",{
    method:"POST",body:{player_id:context.id,save_key,value},
    prefer:"resolution="+(replace?"merge-duplicates":"ignore-duplicates")
  },context);
  const mergeRating=(level_id,stars,context=scope())=>cloud("rpc/save_game_rating",{
    method:"POST",body:{level_id,stars:Number.isInteger(stars)?stars:null}
  },context);
  async function importGuest(context=scope()){
    assertScope(context);
    const profile=read(guestProfileKey),checkpoints=[];
    for(let i=0;i<localStorage.length;i++){
      const key=localStorage.key(i);
      if(!key?.startsWith(checkpointPrefix))continue;
      const value=localStorage.getItem(key),snapshot=read(key);
      if(!snapshot?.id||!Number.isInteger(snapshot.revision)||new Blob([value]).size>490000)continue;
      checkpoints.push({snapshot,value});
    }
    for(const [id,stars] of Object.entries(profile?.ratings??{}))await mergeRating(id,stars,context);
    if(profile?.outfit)await insert("appearance",profile.outfit,false,context);
    for(const {snapshot,value} of checkpoints){
      const levelKey="checkpoint:"+snapshot.id;
      const previous=await lookup(levelKey,context);
      if(!previous)await insert(levelKey,{revision:snapshot.revision,checkpoint:value},false,context);
    }
    assertScope(context);
  }
  async function touchPreferences(value,{ifMissing=false,context=scope()}={}){
    await ready;assertScope(context);
    if(value===undefined)return (await lookup("touch-controls",context))?.value??null;
    const preferences=sanitizeStinyTouchPreferences(value);
    return insert("touch-controls",preferences,!ifMissing,context);
  }
  async function profile(url,data,context=scope()){
    assertScope(context);
    if(url==="/api/appearance"){
      if(data===undefined)return (await lookup("appearance",context))?.value??null;
      return insert("appearance",data,true,context);
    }
    if(data!==undefined)return mergeRating(data.id,data.stars,context);
    const rows=await cloud("game_saves?"+new URLSearchParams({player_id:"eq."+context.id,select:"save_key,value",save_key:"like.rating:*"}),undefined,context);
    return url.includes("?ratings=1")?rows.map(row=>({level_id:row.save_key.slice(7),stars:row.value})):
      rows.map(row=>row.save_key.slice(7));
  }
  async function checkpointRevisions(context=scope()){
    const rows=await cloud("game_saves?"+new URLSearchParams({player_id:"eq."+context.id,select:"save_key,revision:value->revision",save_key:"like.checkpoint:*","value->>checkpoint":"not.is.null"}),undefined,context);
    return new Map(rows.map(row=>[row.save_key.slice("checkpoint:".length),row.revision]));
  }
  // The token is part of the existing JSONB value, not a schema migration.
  // Never perform an unconditional upsert/delete for a running level.
  async function checkpoint(snapshot,method,body,context=scope(),expected){
    const key="checkpoint:"+snapshot.id;
    if(!method)return (await lookup(key,context))?.value??null;
    const conflict=()=>Object.assign(new Error("Checkpoint se mezitím změnil."),{code:"CHECKPOINT_CONFLICT"});
    if(expected===undefined)throw conflict(); // server was not observed (e.g. offline)
    if(method==="DELETE"&&expected===null)return null;
    if(expected&&expected.revision>snapshot.revision)throw conflict();
    if(expected&&!expected.syncId){
      const current=(await lookup(key,context))?.value;
      if(!current||current.syncId||current.revision!==expected.revision||current.checkpoint!==expected.legacyCheckpoint)throw conflict();
    }
    const value=method==="PUT"?{revision:snapshot.revision,checkpoint:body,syncId:JSON.parse(body).checkpointSync.id}:
      {revision:snapshot.revision,checkpoint:null,syncId:crypto.randomUUID()};
    if(method==="PUT"&&(!value.syncId||typeof value.syncId!=="string"))throw conflict();
    if(method==="PUT"&&expected===null){
      const rows=await cloud("game_saves",{
        method:"POST",body:{player_id:context.id,save_key:key,value},
        prefer:"resolution=ignore-duplicates,return=representation"
      },context);
      if(rows?.length!==1)throw conflict();
      return value;
    }
    // A legacy row has no syncId. A first successful migration adds a token;
    // all subsequent writes compare it atomically. Deletion is a tokenized
    // tombstone, so a client that saw an empty slot cannot resurrect it.
    const query=new URLSearchParams({player_id:"eq."+context.id,save_key:"eq."+key,
      "value->>revision":"eq."+expected.revision,
      "value->>syncId":expected.syncId?"eq."+expected.syncId:"is.null"});
    const rows=await cloud("game_saves?"+query,{
      method:"PATCH",body:{value},
      prefer:"return=representation"
    },context);
    if(rows?.length!==1)throw conflict();
    return value;
  }
  function localCheckpoints(context=scope()){
    try{
      assertScope(context);
      const browserStorage=localStorage;
      const prefix=context.id?"stiny-account:"+context.id+":":"";
      return {
        getItem:key=>{assertScope(context);return browserStorage.getItem(prefix+key);},
        setItem:(key,value)=>{assertScope(context);return browserStorage.setItem(prefix+key,value);},
        removeItem:key=>{assertScope(context);return browserStorage.removeItem(prefix+key);},
        keys:prefixKey=>{assertScope(context);const keys=[];const start=prefix+prefixKey;
          for(let i=0;i<browserStorage.length;i++){const key=browserStorage.key(i);if(key?.startsWith(start))keys.push(key.slice(prefix.length));}
          return keys;
        }
      };
    }catch{return null;}
  }
  async function setup(){
    await ready;
    const accountButton=document.getElementById("account-button");
    if(!config?.key)return;
    const dialog=document.getElementById("account-dialog");
    const options=[...dialog.querySelectorAll("[data-provider]")];
    const signedIn=document.getElementById("account-signed-in");
    const status=document.getElementById("account-status");
    const logout=document.getElementById("account-logout");
    const importButton=document.getElementById("account-import");
    const form=document.getElementById("account-form");
    const email=document.getElementById("account-email");
    const remember=document.getElementById("remember-player"),emailKey="ps-hra-email-v1";
    let rememberedAddress="";
    if(remember){
      try{
        const saved=localStorage.getItem(emailKey);
        if(saved){
          rememberedAddress=saved;
          if(!email.value)email.value=saved;
          remember.checked=email.value.trim().toLowerCase()===saved.trim().toLowerCase();
        }
      }catch{}
      remember.onchange=()=>{if(!remember.checked)try{localStorage.removeItem(emailKey)}catch{}};
    }
    const auto=document.getElementById("player-auto");
    const enabled=window.top===window&&window.isSecureContext&&!!window.PasswordCredential&&
      typeof navigator.credentials?.get==="function"&&typeof navigator.credentials?.store==="function";
    auto.parentElement.hidden=!enabled;
    const normalizedEmail=value=>typeof value==="string"?value.trim().toLowerCase():"";
    let consentEmail=normalizedEmail(readAuto());
    // Do not transfer an earlier player's choice to another address.
    function checkConsent(){
      if(rememberedAddress&&normalizedEmail(email.value)!==normalizedEmail(rememberedAddress)){
        remember.checked=false;
        rememberedAddress="";
      }
      if(auto.checked&&normalizedEmail(email.value)!==consentEmail)auto.checked=false;
    }
    email.addEventListener("input",checkConsent);
    email.addEventListener("change",checkConsent);
    auto.onchange=()=>{
      consentEmail=auto.checked?normalizedEmail(email.value):"";
      if(auto.checked){remember.checked=true;rememberedAddress=email.value.trim();}
      else removeAuto();
    };
    remember.addEventListener("change",()=>{
      rememberedAddress=remember.checked?email.value.trim():"";
      if(!remember.checked){auto.checked=false;removeAuto();}
    });
    window.addEventListener("storage",event=>{
      if(event.key==null||event.key===autoKey||event.key===emailKey){
        auto.checked=false;
        consentEmail="";
      }
      if(event.key!=null&&event.key!==emailKey)return;
      if(!session&&rememberedAddress&&normalizedEmail(email.value)===normalizedEmail(rememberedAddress)){
        email.value="";
        password.value="";
        reveal(false);
      }
      remember.checked=false;
      rememberedAddress="";
    });
    function readAuto(){
      try{
        const saved=localStorage.getItem(emailKey);
        return saved&&saved===localStorage.getItem(autoKey)?saved:null;
      }catch{return null;}
    }
    // All Pages apps share an origin. Only clearing storage or changing
    // the saved identity/consent should cancel a pending silent login.
    function unrelatedStorage(event){
      return event?.type==="storage"&&event.key!=null&&event.key!==emailKey&&event.key!==autoKey;
    }
    function startManagerLogin(){
      const saved=readAuto();
      if(!enabled||!saved||session||location.hash||location.search)return;
      if(!document.hidden&&navigator.onLine!==false)return void resumeFromManager();
      const intent=authIntent;
      const deadline=Date.now()+300000;
      const listeners=new AbortController();
      const timer=setTimeout(cancel,300000);
      function cancel(event){
        if(unrelatedStorage(event))return;
        clearTimeout(timer);
        listeners.abort();
      }
      function resume(){
        if(document.hidden||navigator.onLine===false)return;
        cancel();
        if(Date.now()>=deadline||intent!==authIntent||saved!==readAuto()||dialog.open||
           normalizedEmail(email.value)!==normalizedEmail(saved))return;
        void resumeFromManager();
      }
      const options={capture:true,signal:listeners.signal};
      for(const event of ["pagehide","pointerdown","keydown","storage","game-account-change"])
        window.addEventListener(event,cancel,options);
      document.addEventListener("visibilitychange",resume,options);
      window.addEventListener("online",resume,options);
    }
    async function resumeFromManager(){
      const saved=readAuto();
      if(!enabled||!saved||session||document.hidden||location.hash||location.search)return;
      auto.checked=true;checkConsent();
      const intent=authIntent;
      let stopped=false;
      const cancel=event=>{if(!unrelatedStorage(event))stopped=true};
      const events=["pointerdown","keydown","pagehide","visibilitychange","storage"];
      for(const event of events)window.addEventListener(event,cancel,true);
      const valid=()=>auto.checked&&normalizedEmail(email.value)===normalizedEmail(saved)&&!stopped&&!session&&intent===authIntent&&saved===readAuto()&&!dialog.open;
      try{
        const entry=await navigator.credentials.get({password:true,mediation:"silent",signal:AbortSignal.timeout(8000)});
        if(!valid()||entry?.type!=="password"||normalizedEmail(entry.id)!==normalizedEmail(saved)||!entry.password)return;
        const context=scope();
        const data=await credentialRequest({action:"login",email:saved,password:entry.password});
        if(!valid()||!current(context)||data.user?.email?.toLowerCase()!==saved.toLowerCase())return;
        acceptSession(data,"password",saved,context);
        window.dispatchEvent(new Event("game-account-change"));
      }catch(error){
        if(valid()&&error?.code==="invalid_credentials"){removeAuto();auto.checked=false;}
      }finally{
        for(const event of events)window.removeEventListener(event,cancel,true);
      }
    }
    const password=document.getElementById("account-password");
    const name=document.getElementById("account-name");
    const mode=document.getElementById("account-mode");
    const submit=document.getElementById("account-submit");
    const importField=document.getElementById("account-import-field");
    const importProgress=document.getElementById("account-import-progress");
    const continueButton=document.getElementById("continue-game");
    const chatLink=document.getElementById("account-chatgpt");
    const chatConfirm=document.getElementById("account-chatgpt-confirm");
    const chatUnlink=document.getElementById("account-chatgpt-unlink");
    const forgot=document.getElementById("account-forgot");
    const recoveryForm=document.getElementById("account-recovery-form");
    const recoveryEmail=document.getElementById("account-recovery-email");
    const newPassword=document.getElementById("account-new-password");
    const recoverySubmit=document.getElementById("account-recovery-submit");
    const recoveryBack=document.getElementById("account-recovery-back");
    let recoveryMode=recoveryToken?"change":null;
    let registering=false,hasGuestProgress=false,chatLinked=null;

    const element=id=>document.getElementById(id);
    const profileTabs=element("profile-tabs"), profileTab=element("profile-tab"), accountTab=element("account-tab");
    const profileOverview=element("profile-overview"), accountPanel=element("profile-account");
    const nicknameForm=element("profile-name-form"), nickname=element("profile-name");
    const editNickname=element("profile-edit"), emailOutput=element("profile-email");
    let accountSelected=false;
    function toggleNickname(open){
      nicknameForm.hidden=!open;
      editNickname.setAttribute("aria-expanded",String(open));
      if(open){
        nickname.value=session?.name??"";
        nickname.focus();
      }
    }
    function selectProfileTab(account){
      accountSelected=account;
      render();
    }
    profileTab.onclick=()=>selectProfileTab(false);
    accountTab.onclick=()=>selectProfileTab(true);
    function openProfileData(){
      const player=session?.id;
      if(!player)return;
      window.dispatchEvent(new Event("game-profile-open"));

    }
    editNickname.onclick=()=>toggleNickname(nicknameForm.hidden);
    nicknameForm.onsubmit=async event=>{
      event.preventDefault();
      const display_name=nickname.value.trim();
      if(display_name.length<2||display_name.length>32||/[\p{Cc}\p{Cf}]/u.test(display_name)){
        status.textContent="Přezdívka musí mít 2 až 32 znaků.";
        return;
      }
      const context=scope(),saveButton=nicknameForm.querySelector("button");
      saveButton.disabled=true;
      try{
        const token=await accessToken(context);assertScope(context);
        if(!token)throw new Error("Přihlas se.");
        const user=await request("/auth/v1/user",{method:"PUT",token,body:{data:{display_name}}});
        if(!current(context))return;
        saveSession({...session,name:user.user_metadata.display_name});
        toggleNickname(false);
        render();
        status.textContent="Přezdívka uložena.";
      }catch{if(current(context))status.textContent="Přezdívku se nepodařilo uložit.";}
      finally{saveButton.disabled=false;}
    };

    async function refreshChatLink(){
      const context=scope();
      chatLinked=null;
      render();
      if(!context.id||!config.chatgpt)return;
      try{
        const data=await chatAccount("status",undefined,context);
        if(current(context)){chatLinked=data.linked;render();}
      }catch{}
    }
    const render=()=>{
      accountButton.hidden=false;
      accountButton.classList.toggle("gold",!session);
      continueButton.classList.toggle("gold",Boolean(session));
      accountButton.querySelector("span").textContent=session?"Můj profil":"Přihlásit se";
      continueButton.querySelector("span").textContent="Spustit výcvik";
      document.getElementById("account-title").textContent=recoveryMode==="change"?"Nastavit nové heslo":
        recoveryMode?"Zapomenuté heslo":session?"Můj profil":registering?"Vytvořit účet":"Přihlásit se";
      form.hidden=Boolean(session)||!config.password||Boolean(recoveryMode);
      forgot.hidden=!config.recovery||registering;
      recoveryForm.hidden=!recoveryMode;
      document.getElementById("account-recovery-email-row").hidden=recoveryMode==="change";
      document.getElementById("account-new-password-row").hidden=recoveryMode!=="change";
      recoveryEmail.required=recoveryMode==="request";
      newPassword.required=recoveryMode==="change";
      recoverySubmit.textContent=recoveryMode==="change"?"Uložit nové heslo":"Poslat odkaz";
      document.getElementById("account-name-field").hidden=!registering;
      name.required=registering;
      password.autocomplete=registering?"new-password":"current-password";
      password.minLength=registering?10:1;
      document.getElementById("account-password-hint").hidden=!registering;
      importField.hidden=!registering||!hasGuestProgress;
      submit.textContent=registering?"Vytvořit účet":"Přihlásit se";
      mode.textContent=registering?"Už mám účet":"Vytvořit účet";
      for(const button of options){
        button.hidden=Boolean(recoveryMode)||!config.providers.includes(button.dataset.provider);
        const provider=button.dataset.provider==="google"?"Google":"Apple";
        button.textContent=session?"Propojit s "+provider:"Přihlásit se přes "+provider;
      }
      const showLink=session?chatLinked===false&&!linkConfirmation:!registering;
      chatLink.hidden=Boolean(recoveryMode)||!config.chatgpt||!showLink;
      chatLink.textContent=session?"Propojit s ChatGPT":"Pokračovat přes ChatGPT";
      chatLink.href="/signin-with-chatgpt?return_to="+encodeURIComponent("/hra/?chatgpt="+(session?"link":"login"));
      chatConfirm.hidden=!session||!linkConfirmation;
      chatUnlink.hidden=Boolean(recoveryMode)||!session||!chatLinked;
      const showProfile=Boolean(session)&&!recoveryMode;
      dialog.classList.toggle("has-profile",showProfile);
      profileTabs.hidden=!showProfile;
      profileOverview.hidden=!showProfile||accountSelected;
      accountPanel.hidden=Boolean(recoveryMode)||(showProfile&&!accountSelected);
      profileTab.setAttribute("aria-pressed",String(!accountSelected));
      accountTab.setAttribute("aria-pressed",String(accountSelected));
      element("profile-account-info").hidden=!showProfile;
      element("profile-chatgpt-row").hidden=!config.chatgpt;
      element("profile-chatgpt-state").textContent=chatLinked===null?"Neověřeno":chatLinked?"Propojeno":"Nepropojeno";
      signedIn.toggleAttribute("data-user-text",Boolean(session?.name));
      signedIn.textContent=session?.name||"Hráč";
      emailOutput.textContent=session?.email||"Zobrazí se po přihlášení e-mailem na tomto zařízení.";
      document.getElementById("change-password").hidden=Boolean(recoveryMode)||!session;logout.hidden=Boolean(recoveryMode)||!session;
      importButton.hidden=Boolean(recoveryMode)||!session||!hasGuestProgress;
    };
    accountButton.onclick=()=>{
      scope();
      try{
        const guest=read(guestProfileKey);
        hasGuestProgress=Boolean(guest?.outfit||Object.keys(guest?.ratings??{}).length||
          Object.keys(localStorage).some(key=>key.startsWith(checkpointPrefix)));
      }catch{hasGuestProgress=false;}
      registering=false;
      accountSelected=false;
      status.textContent="";
      render();
      dialog.showModal();
      openProfileData();
      refreshChatLink();
    };
    chatLink.onclick=event=>{
      try{
        scope();
        sessionStorage.setItem(chatAttemptKey,JSON.stringify({action:session?"link":"login",playerId:session?.id,generation:sessionTag(session)}));
      }catch{
        event.preventDefault();
        status.textContent="Přihlášení potřebuje povolené úložiště prohlížeče.";
      }
    };
    chatConfirm.onclick=async()=>{
      const context=scope();
      if(!context.id||!linkConfirmation)return;
      chatConfirm.disabled=true;
      try{
        await chatAccount("link",linkConfirmation.identityTag,context);
        if(!current(context))return;
        linkConfirmation=null;
        chatLinked=true;
        status.textContent="ChatGPT je propojený s herním profilem.";
        render();
      }catch(error){
        if(!current(context))return;
        status.textContent=error.status===409?"Jeden z těchto účtů už je propojený s jiným účtem.":
          "Účty se nepodařilo propojit. Zkus to znovu.";
      }finally{chatConfirm.disabled=false;}
    };
    chatUnlink.onclick=async()=>{
      const context=scope();
      chatUnlink.disabled=true;
      try{
        await chatAccount("unlink",undefined,context);
        if(!current(context))return;
        chatLinked=false;
        status.textContent="Propojení s ChatGPT bylo odebráno.";
        render();
      }catch{if(current(context))status.textContent="Propojení se nepodařilo odebrat.";}
      finally{chatUnlink.disabled=false;}
    };
    const eye=document.getElementById("pw-eye");
    function reveal(visible){
      password.type=visible?"text":"password";
      eye.textContent=visible?"Skrýt":"Ukázat";
      eye.setAttribute("aria-pressed",String(visible));
    }
    eye.onclick=()=>reveal(password.type==="password");
    dialog.addEventListener("close",()=>reveal(false));
    document.addEventListener("visibilitychange",()=>{if(document.hidden)reveal(false)});
    document.getElementById("change-password").onclick=()=>{
      if(!session)return;
      const username=document.getElementById("change-username");
      username.value=session.email||"";
      username.disabled=!username.value;
      recoveryMode="change";
      newPassword.value="";
      status.textContent="Zvol alespoň 10 znaků. Po změně se znovu přihlásíš.";
      render();
      newPassword.focus();
    };
    forgot.onclick=()=>{
      document.getElementById("change-username").disabled=true;
      recoveryMode="request";
      recoveryEmail.value=email.value;
      status.textContent="";
      render();
      recoveryEmail.focus();
    };
    recoveryBack.onclick=()=>{
      recoveryMode=null;
      recoveryToken=null;
      newPassword.value="";
      status.textContent="";
      render();
    };
    recoveryForm.onsubmit=async event=>{
      event.preventDefault();
      const changing=recoveryMode==="change",context=scope();
      recoverySubmit.disabled=true;
      recoveryBack.disabled=true;
      try{
        status.textContent=changing?"Ukládám nové heslo…":"Odesílám žádost…";
        if(changing){
          if(new TextEncoder().encode(newPassword.value).length>72){
            status.textContent="Heslo je příliš dlouhé.";
            return;
          }
          const chosen=newPassword.value;
          const token=await accessToken(context);
          assertScope(context);
          if(!token||recoveryMode!=="change")return;
          const changed=await request("/auth/v1/user",{method:"PUT",token,body:{password:chosen}});
          if(changed?.id!==context.id)throw Error("Účet se změnil");
          if(current(context)&&enabled&&session?.email&&
             changed.email?.toLowerCase()===session.email.toLowerCase()){
            try{
              navigator.credentials.store(new PasswordCredential({
                id:session.email,password:chosen
              })).catch(()=>{});
            }catch{}
          }
          if(!current(context))return;
          recoveryToken=null;
          newPassword.value="";
          recoveryMode=null;
          const signingOut=signOut(),guest=scope();
          await signingOut;
          if(!current(guest)||guest.id)return;
          chatLinked=null;
          status.textContent="Heslo je změněné. Přihlas se novým heslem.";
          render();
        }else{
          await credentialRequest({action:"recover",email:recoveryEmail.value.trim()});
          if(current(context))status.textContent="Pokud k této adrese existuje profil, přijde ti e-mail s odkazem.";
        }
      }catch(error){
        if(!current(context))return;
        status.textContent=changing?"Heslo se nepodařilo změnit. Zkus jiné heslo nebo se znovu přihlas.":
          "Obnova hesla se teď nepodařila. Zkus to znovu.";
      }finally{recoverySubmit.disabled=false;recoveryBack.disabled=false;}
    };
    mode.onclick=()=>{
      reveal(false);registering=!registering;
      password.value="";
      status.textContent="";
      render();
      (registering?name:email).focus();
    };
    form.onsubmit=async event=>{
      event.preventDefault();
      submit.disabled=true;
      mode.disabled=true;
      reveal(false);const creating=registering;
      const importAfterCreating=creating&&hasGuestProgress&&importProgress.checked;
      try{
        status.textContent=creating?"Zakládám profil…":"Přihlašuji…";
        if(new TextEncoder().encode(password.value).length>72){
          status.textContent="Heslo je příliš dlouhé.";
          return;
        }
        const loginEmail=email.value.trim();
        checkConsent();
        const entered=password.value;
        const loggedIn=await credentials(creating?"register":"login",email.value.trim(),password.value,name.value.trim());
        if(!current(loggedIn))return;
        removeAuto();
        if(remember?.checked)try{
          localStorage.setItem(emailKey,loginEmail);
          rememberedAddress=loginEmail;
          if(enabled&&auto.checked&&consentEmail===normalizedEmail(loginEmail))localStorage.setItem(autoKey,loginEmail);
        }catch{}
        if(window.PasswordCredential && navigator.credentials?.store && window.top===window){
          try{navigator.credentials.store(new PasswordCredential({id:loginEmail,password:entered})).catch(()=>{});}catch{}
        }
        window.dispatchEvent(new Event("game-account-change"));
        password.value="";
        status.textContent=creating?"Profil je vytvořený.":"Přihlášeno.";
        if(importAfterCreating){
          try{await importGuest(loggedIn);if(current(loggedIn))status.textContent="Profil je vytvořený. Postup hosta je v účtu.";}
          catch{if(current(loggedIn))status.textContent="Profil je vytvořený. Přenos postupu můžeš zopakovat níže."; }
        }
        if(!current(loggedIn))return;
        refreshChatLink();
        openProfileData();
      }catch(error){
        if(error.code==="ACCOUNT_CHANGED")return;
        if(error.code==="CONFIRM_MAIL"){
          password.value="";
          registering=false;render();
          status.textContent="Potvrď adresu v e-mailu a vrať se sem k přihlášení. Pokud účet už máš, přihlas se rovnou.";
          return;
        }
        status.textContent={
          422:"Zkontroluj e-mail a sílu hesla.",
          400:creating?"Zkontroluj e-mail, přezdívku a délku hesla.":"E-mail nebo heslo nesouhlasí. Zkontroluj údaje pro nový účet.",
          401:"E-mail nebo heslo nesouhlasí.",
          409:"Účet se nepodařilo vytvořit. Jestli už máš profil, zkus se přihlásit.",
          429:"Příliš mnoho pokusů. Zkus to později."
        }[error.status]??"Herní účet je dočasně nedostupný. Zkus to znovu.";
      }finally{submit.disabled=false;mode.disabled=false;}
    };
    for(const button of options)button.onclick=async()=>{
      button.disabled=true;
      try{await signIn(button.dataset.provider);}
      catch{status.textContent="Přihlášení se nepodařilo spustit. Zkus to znovu.";button.disabled=false;}
    };
    importButton.onclick=async()=>{
      const context=scope();
      importButton.disabled=true;
      try{await importGuest(context);if(current(context))status.textContent="Postup hosta je v účtu.";}
      catch{if(current(context))status.textContent="Přenos se nezdařil. Zkus to znovu.";}
      finally{importButton.disabled=false;}
    };
    logout.onclick=async()=>{
      logout.disabled=true;
      const previous=scope(),clearSiteLogin=session?.method==="chatgpt"||chatLinked;
      auto.checked=false;
      consentEmail="";
      if(!remember.checked)email.value="";
      const pending=signOut(),guest=scope();
      chatLinked=null;linkConfirmation=null;
      status.textContent="Odhlášeno. Hraješ jako host.";render();
      const result=await pending;
      logout.disabled=false;
      if(!current(guest)||guest.id)return;
      if(!result.cleared){status.textContent="Odhlášeno v této kartě. Úložiště prohlížeče se nepodařilo vyčistit.";return;}
      if(clearSiteLogin&&previous.id)window.top.location.href="/signout-with-chatgpt?return_to="+encodeURIComponent("/hra/");
    };
    window.addEventListener("game-account-change",()=>{
      chatLinked=null;linkConfirmation=null;toggleNickname(false);accountSelected=false;
      password.value="";recoveryMode=null;recoveryToken=null;newPassword.value="";status.textContent="";render();
      if(session&&dialog.open){openProfileData();void refreshChatLink();}
    });
    document.getElementById("account-close").onclick=()=>dialog.close();
    dialog.addEventListener("close",()=>{
      password.value="";
      toggleNickname(false);
      linkConfirmation=null;
      recoveryMode=null;
      recoveryToken=null;
      newPassword.value="";
    });
    accountSelected=Boolean(linkConfirmation);
    render();
    if(!callbackStatus&&!linkConfirmation&&!recoveryToken)startManagerLogin();
    if(callbackStatus||linkConfirmation||recoveryToken){
      status.textContent=linkConfirmation?(linkConfirmation.email?
        "Propojit herní profil s účtem "+linkConfirmation.email+"?":"Propojit herní profil s přihlášeným účtem ChatGPT?"):callbackStatus;
      dialog.showModal();
      openProfileData();
      refreshChatLink();
    }
  }
  return {ready,setup,profile,touchPreferences,checkpoint,checkpointRevisions,localCheckpoints,scope,current,assertScope,accountId:()=>scope().id,
    isSignedIn:()=>Boolean(scope().id&&config?.key)};
})();
gameAccount.setup();
