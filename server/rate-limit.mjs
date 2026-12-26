export function allowWithinWindow(store,key,max,windowMs,now=Date.now()){
 const entries=(store.get(key)||[]).filter(timestamp=>timestamp>now-windowMs);
 if(entries.length>=max)return false;
 entries.push(now);store.set(key,entries);
 if(store.size>5000){
  for(const [candidate,times] of store)if(!times.length||times.at(-1)<=now-600000)store.delete(candidate);
  while(store.size>6000)store.delete(store.keys().next().value);
 }
 return true;
}
