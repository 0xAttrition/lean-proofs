// Same-origin durable storage for the public preflight record only. Use a
// separate wallet for all signer recovery. Resolve only after IDB commits.
export async function openVenue4Journal(cluster='devnet') {
  if (!['mainnet','devnet'].includes(cluster)) throw new Error('Unknown settlement network.');
  if (!globalThis.indexedDB) throw new Error('Persistent storage unavailable.');
  const db = await new Promise((resolve,reject)=>{
    const request=indexedDB.open('lean-venue4-'+cluster,1);
    request.onupgradeneeded=()=>request.result.createObjectStore('stages');
    request.onsuccess=()=>resolve(request.result);
    request.onerror=request.onblocked=()=>reject(new Error('Cannot open settlement journal.'));
  });
  db.onversionchange=()=>db.close();
  function access(key, expected, next) {
    const writing=next!==undefined;
    return new Promise((resolve,reject)=>{
      const tx=db.transaction('stages',writing?'readwrite':'readonly',{durability:'strict'});
      const store=tx.objectStore('stages'),read=store.get(key);
      let result;
      tx.oncomplete=()=>resolve(result);
      tx.onabort=()=>reject(new Error('Settlement journal did not commit.'));
      read.onsuccess=()=>{
        if(!writing) { result=read.result??null; return; }
        result=(read.result===undefined ? null : read.result.checksum)===expected;
        if(result)store.put(next,key);
      };
    });
  }
  return {
    load:key=>access(key),
    compareAndSet(key,expected,next) {
      const fields=['version','cluster','program','walletCaps','launch','payer','pool','position','nft','wsol',
        'tokenProgram','saleHash','slot','blockHeight','lastValidBlockHeight','blockhash','stage','checksum'];
      if(!next || next.cluster!==cluster || Object.keys(next).length!==fields.length ||
        fields.some(k=>!Object.hasOwn(next,k) || !['string','boolean','number'].includes(typeof next[k])) ||
        !['prepare','finalize'].includes(next.stage) || !/^[a-f0-9]{64}$/.test(next.checksum))
        throw new Error('Expected a public recovery record.');
      return access(key,expected,Object.fromEntries(fields.map(k=>[k,next[k]])));
    },
    close:()=>db.close(),
  };
}
