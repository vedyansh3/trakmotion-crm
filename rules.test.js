import {initializeTestEnvironment, assertSucceeds, assertFails} from '@firebase/rules-unit-testing';
import {doc,getDoc,getDocs,setDoc,updateDoc,deleteDoc,collection,query,where,writeBatch,serverTimestamp,arrayUnion} from 'firebase/firestore';
import {readFileSync} from 'node:fs';
import {test,before,after,beforeEach} from 'node:test';

let env;
const U = {
  sa:{role:'superadmin',teamId:'main'}, ad1:{role:'admin',teamId:'main'}, ad2:{role:'admin',teamId:'main'},
  mA:{role:'manager',teamId:'A'}, mB:{role:'manager',teamId:'B'},
  eA1:{role:'employee',teamId:'A'}, eA2:{role:'employee',teamId:'A'}, eB1:{role:'employee',teamId:'B'}
};
const lead = (to, team) => ({name:'Lead',phone:'9999',stage:'New',status:'open',value:0,tags:[],priority:'normal',assignedTo:to,teamId:team,createdBy:to,createdAt:new Date(),autoDone:[]});
const quote = (to, team) => ({no:'TM-1',leadId:'LA2',leadName:'Lead',items:[{name:'GPS',qty:1,price:3500}],discount:0,tax:18,terms:'',status:'draft',validTill:'2027-01-01',assignedTo:to,teamId:team,by:to,at:new Date()});
const as = id => env.authenticatedContext(id, {email:id+'@t.in'}).firestore();

before(async () => { env = await initializeTestEnvironment({projectId:'demo-trakmotion', firestore:{rules:readFileSync('firestore.rules','utf8'), host:'127.0.0.1', port:8080}}); });
after(async () => { await env.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async c => { const d = c.firestore();
    for (const [id,u] of Object.entries(U)) await setDoc(doc(d,'users',id), {email:id+'@t.in',name:id,active:true,createdAt:new Date(),...u});
    await setDoc(doc(d,'leads','LA1'), lead('eA1','A')); await setDoc(doc(d,'leads','LA2'), lead('eA2','A')); await setDoc(doc(d,'leads','LB1'), lead('eB1','B'));
    await setDoc(doc(d,'quotes','QA2'), quote('eA2','A'));
    await setDoc(doc(d,'automations','AU1'), {name:'Welcome',trigger:'created',stage:'',action:'add_tag',value:'new',days:1,enabled:true});
    await setDoc(doc(d,'integrations','wa'), {enabled:false,provider:'whatsapp'});
    await setDoc(doc(d,'pipelines','P1'), {name:'Dealer',stages:['New','Visit','Won'],order:1});
    await setDoc(doc(d,'leads','LP1'), {...lead('eA1','A'), pipelineId:'P1', stage:'Visit'});
  });
});
const audit = (target, toRole, actor) => ({target, actor, actorName:actor, fromRole:'employee', toRole, fromActive:true, toActive:true, at:serverTimestamp()});

test('1 employee cannot read other users or list users', async () => {
  await assertFails(getDoc(doc(as('eA1'),'users','eA2')));
  await assertFails(getDocs(collection(as('eA1'),'users')));
  await assertSucceeds(getDoc(doc(as('eA1'),'users','eA1')));
});
test('2 employee cannot change own role/active/team', async () => {
  await assertFails(updateDoc(doc(as('eA1'),'users','eA1'), {role:'admin'}));
  await assertFails(updateDoc(doc(as('eA1'),'users','eA1'), {teamId:'B'}));
  await assertSucceeds(updateDoc(doc(as('eA1'),'users','eA1'), {name:'New Name'}));
});
test('3 admin cannot promote self to superadmin', async () => {
  const d = as('ad1'), b = writeBatch(d);
  b.set(doc(d,'auditLogs','x1'), audit('ad1','superadmin','ad1')); b.update(doc(d,'users','ad1'), {role:'superadmin', lastAuditId:'x1'});
  await assertFails(b.commit());
  await assertFails(updateDoc(doc(as('ad1'),'users','ad1'), {role:'superadmin'}));
});
test('4 admin cannot change another admin or superadmin role', async () => {
  for (const t of ['ad2','sa']) { const d = as('ad1'), b = writeBatch(d);
    b.set(doc(d,'auditLogs','x'+t), audit(t,'employee','ad1')); b.update(doc(d,'users',t), {role:'employee', lastAuditId:'x'+t});
    await assertFails(b.commit()); }
});
test('4b admin cannot change employee role either (only superadmin)', async () => {
  const d = as('ad1'), b = writeBatch(d);
  b.set(doc(d,'auditLogs','y1'), audit('eA1','manager','ad1')); b.update(doc(d,'users','eA1'), {role:'manager', lastAuditId:'y1'});
  await assertFails(b.commit());
});
test('5 manager sees only own team data', async () => {
  await assertSucceeds(getDoc(doc(as('mA'),'leads','LA1')));
  await assertFails(getDoc(doc(as('mA'),'leads','LB1')));
  await assertSucceeds(getDocs(query(collection(as('mA'),'leads'), where('teamId','==','A'))));
  await assertFails(getDocs(collection(as('mA'),'leads')));
  await assertFails(getDoc(doc(as('mA'),'users','eB1')));
  await assertSucceeds(getDoc(doc(as('mA'),'users','eA1')));
});
test('6 employee cannot reassign or edit another employee quotation', async () => {
  await assertFails(updateDoc(doc(as('eA1'),'quotes','QA2'), {status:'sent'}));
  await assertFails(updateDoc(doc(as('eA2'),'quotes','QA2'), {assignedTo:'eA1'}));
  await assertSucceeds(updateDoc(doc(as('eA2'),'quotes','QA2'), {status:'sent'}));
  await assertFails(updateDoc(doc(as('eA2'),'quotes','QA2'), {items:[{name:'GPS',qty:1,price:1}]})); // locked after sent
  await assertSucceeds(updateDoc(doc(as('mA'),'quotes','QA2'), {assignedTo:'eA1'}));
});
test('7 fabricated automation logs are rejected, real batch accepted', async () => {
  const log = (by, leadId, key) => ({auto:'Welcome',autoId:'AU1',leadId,key,res:'ok',at:serverTimestamp(),by});
  await assertFails(setDoc(doc(as('eA1'),'autologs','f1'), log('eA1','LA1','AU1:created:')));
  const d = as('eA1'), b = writeBatch(d);
  b.update(doc(d,'leads','LA1'), {autoDone:arrayUnion('AU1:created:')}); b.set(doc(d,'autologs','g1'), log('eA1','LA1','AU1:created:'));
  await assertSucceeds(b.commit());
  const d2 = as('eA1'), b2 = writeBatch(d2);
  b2.update(doc(d2,'leads','LA2'), {autoDone:arrayUnion('AU1:created:')}); b2.set(doc(d2,'autologs','g2'), log('eA1','LA2','AU1:created:'));
  await assertFails(b2.commit());
  await assertFails(setDoc(doc(as('eA1'),'autologs','f3'), {...log('eA1','LA1','AU9:created:'), autoId:'AU9'}));
});
test('8 integrations/settings protected', async () => {
  await assertFails(getDoc(doc(as('eA1'),'integrations','wa')));
  await assertFails(getDoc(doc(as('ad1'),'integrations','wa')));
  await assertSucceeds(getDoc(doc(as('sa'),'integrations','wa')));
  await assertFails(setDoc(doc(as('sa'),'integrations','wa'), {enabled:true, apiToken:'secret'}));
  await assertFails(setDoc(doc(as('eA1'),'settings','main'), {stages:['New','Won']}));
  await assertSucceeds(setDoc(doc(as('ad1'),'settings','main'), {stages:['New','Won']}));
});
test('9 protected records cannot be modified or deleted', async () => {
  await assertFails(deleteDoc(doc(as('eA1'),'leads','LA1')));
  await assertFails(updateDoc(doc(as('eA1'),'leads','LA1'), {assignedTo:'eA2'}));
  await assertFails(updateDoc(doc(as('eA1'),'leads','LA1'), {createdBy:'eB1'}));
  await assertFails(updateDoc(doc(as('eA1'),'leads','LA1'), {stage:'x'.repeat(41)}));
  await assertFails(deleteDoc(doc(as('eA1'),'users','eA1')));
  await assertSucceeds(updateDoc(doc(as('eA1'),'leads','LA1'), {stage:'Contacted'}));
  await assertSucceeds(deleteDoc(doc(as('mA'),'leads','LA1')));
  await assertFails(deleteDoc(doc(as('mA'),'leads','LB1')));
});
test('9b activity log is append-only and cannot be forged', async () => {
  const a = doc(collection(as('eA1'),'leads','LA1','activities'));
  await assertFails(setDoc(a, {text:'x',by:'mA',byName:'mA',at:serverTimestamp()}));
  const ok = doc(collection(as('eA1'),'leads','LA1','activities'));
  await assertSucceeds(setDoc(ok, {text:'Lead edited',by:'eA1',byName:'eA1',at:serverTimestamp()}));
  await assertFails(updateDoc(ok, {text:'changed'}));
  await assertFails(deleteDoc(ok));
});
test('9c employee can create own lead, not for someone else', async () => {
  const mk = to => ({...lead(to,'A'), createdBy:'eA1', createdAt:serverTimestamp()});
  await assertSucceeds(setDoc(doc(as('eA1'),'leads','N1'), mk('eA1')));
  await assertFails(setDoc(doc(as('eA1'),'leads','N2'), mk('eA2')));
});
test('10 superadmin can change roles with an audit entry, not without', async () => {
  const d = as('sa'), b = writeBatch(d);
  b.set(doc(d,'auditLogs','z1'), audit('eA1','manager','sa')); b.update(doc(d,'users','eA1'), {role:'manager', lastAuditId:'z1'});
  await assertSucceeds(b.commit());
  await assertFails(updateDoc(doc(as('sa'),'users','eA2'), {role:'manager'}));
  await assertSucceeds(getDocs(collection(as('sa'),'users')));
  await assertSucceeds(getDoc(doc(as('sa'),'leads','LB1')));
});
test('10b admin can activate an employee with audit (no role change)', async () => {
  const d = as('ad1'), b = writeBatch(d);
  b.set(doc(d,'auditLogs','w1'), {...audit('eA1','employee','ad1'), toActive:false}); b.update(doc(d,'users','eA1'), {active:false, lastAuditId:'w1'});
  await assertSucceeds(b.commit());
});

test('11 only admins manage pipelines', async () => {
  const p = {name:'Recharge', stages:['New','Done'], order:2};
  await assertFails(setDoc(doc(as('eA1'),'pipelines','P2'), p));
  await assertFails(setDoc(doc(as('mA'),'pipelines','P2'), p));
  await assertSucceeds(setDoc(doc(as('ad1'),'pipelines','P2'), p));
  await assertFails(setDoc(doc(as('ad1'),'pipelines','default'), p));
  await assertFails(setDoc(doc(as('ad1'),'pipelines','P3'), {name:'One', stages:['only'], order:3}));
  await assertSucceeds(getDoc(doc(as('eA1'),'pipelines','P1')));
});
test('12 lead stage must belong to its pipeline', async () => {
  await assertSucceeds(updateDoc(doc(as('eA1'),'leads','LA1'), {pipelineId:'P1', stage:'Visit'}));
  await assertFails(updateDoc(doc(as('eA1'),'leads','LA1'), {pipelineId:'P1', stage:'Nope'}));
  await assertFails(updateDoc(doc(as('eA1'),'leads','LA1'), {pipelineId:'NOPE', stage:'New'}));
  await assertSucceeds(updateDoc(doc(as('eA2'),'leads','LA2'), {stage:'Anything in default'}));
  await assertSucceeds(updateDoc(doc(as('eA1'),'leads','LP1'), {stage:'Won'}));
});
test('13 admin renames a stage and moves its leads in one batch', async () => {
  const d = as('ad1'), b = writeBatch(d);
  b.update(doc(d,'pipelines','P1'), {stages:['New','Site visit','Won']});
  b.update(doc(d,'leads','LP1'), {stage:'Site visit'});
  await assertSucceeds(b.commit());
});
test('14 new lead fields are validated', async () => {
  await assertSucceeds(updateDoc(doc(as('eA1'),'leads','LA1'), {email:'a@b.in', altPhone:'98765', state:'Bihar', address:'x', expectedClose:'2027-01-15'}));
  await assertFails(updateDoc(doc(as('eA1'),'leads','LA1'), {email:'x'.repeat(121)}));
  await assertFails(updateDoc(doc(as('eA1'),'leads','LA1'), {unknownField:'x'}));
});
