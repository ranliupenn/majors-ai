'use strict';
(function () {
  const source=document.currentScript.src;
  const base=source.slice(0,source.lastIndexOf('/')+1);
  const records=new Map(),pending=new Map(),charts=new Map(),chartJobs=new Map();
  window.MAP_FILES={receive(key,value){
    records.set(key,value);
    const job=pending.get(key);
    if(job){pending.delete(key);job.resolve(value);}
  }};
  function load(key){
    if(records.has(key))return Promise.resolve(records.get(key));
    if(pending.has(key))return pending.get(key).promise;
    const script=document.createElement('script');
    let resolve,reject;
    const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});
    pending.set(key,{promise,resolve,reject});
    function fail(){
      const job=pending.get(key);
      if(job){pending.delete(key);job.reject(Error('Please check your connection and retry.'));}
      script.remove();
    }
    script.src=base+key+'.js';script.async=true;
    script.onerror=fail;
    script.onload=()=>{if(pending.has(key))fail();else script.remove();};
    document.head.appendChild(script);
    return promise;
  }
  window.DASHBOARD_DELIVERY={
    destination(key){return records.get('destinations/'+key)??null;},
    loadDestinations(key){return load('destinations/'+key);},
    profileReady(cip){return records.has('profiles/'+cip);},
    loadProfile(cip){return load('profiles/'+cip);},
    chartReady(scope){return charts.has(scope);},
    point(cip,scope){return charts.get(scope)?.get(cip)??null;},
    loadChart(scope){
      if(charts.has(scope))return Promise.resolve();
      if(chartJobs.has(scope))return chartJobs.get(scope);
      const job=Promise.all(window.DASHBOARD_DATA.chart_parts[scope].map(load)).then(parts=>{
        charts.set(scope,new Map(parts.flat().map(row=>[row.cip,row])));
        chartJobs.delete(scope);
      }).catch(error=>{chartJobs.delete(scope);throw error;});
      chartJobs.set(scope,job);
      return job;
    }
  };
}());
