import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { isEmailChallenge, requestEmailAuth, validateResetPassword } from '../src/services/emailAuth.mjs';

const require = createRequire(import.meta.url);
const challenge = { verificationRequired:true,challenge_id:'1337abcd-1234-4567-8910-123456789abc',email:'student@dnsc.edu.ph',expires_at:new Date(Date.now()+600000).toISOString(),resend_at:new Date(Date.now()-1000).toISOString() };
const nodes = tree => Array.isArray(tree) ? tree.flatMap(nodes) : tree && typeof tree === 'object' ? [tree,...nodes(tree.props?.children)] : [];
function screen({ name='EmailCodeScreen',reset=false,initial=challenge,request=async()=>({success:true}),verify=async()=>({token:'verified',user:{id:1}}) }={}) {
  const states=[],refs=[],calls=[],navigation=[]; let s=0,r=0;
  const react={createElement:(type,props,...children)=>({type,props:{...props,children}}),useEffect(){},useState(value){const i=s++;if(!(i in states))states[i]=value;return[states[i],next=>{states[i]=typeof next==='function'?next(states[i]):next;}];},useRef(value){const i=r++;if(!refs[i])refs[i]={current:value};return refs[i];}};
  const source=require('@babel/core').transformSync(readFileSync(new URL(`../src/screens/${name}.js`,import.meta.url),'utf8'),{babelrc:false,configFile:false,plugins:[require.resolve('@babel/plugin-transform-react-jsx'),require.resolve('@babel/plugin-transform-modules-commonjs')]}).code;
  const context=vm.createContext({exports:{},console,Date,require(path){
    if(path==='react')return react;
    if(path==='react-native')return {Text:'Text'};
    if(path.includes('AuthFormLayout'))return {default:'AuthFormLayout',__esModule:true};
    if(path.includes('AuthFields'))return {AuthField:'AuthField',AuthButton:'AuthButton',AuthNotice:'AuthNotice'};
    if(path.includes('AuthContext'))return {useAuth:()=>({verifyEmail:async fields=>{calls.push(['verify',fields]);return verify(fields);}})};
    if(path.includes('AccessibilityContext'))return {useAccessibility:()=>({speak(){},themeColors:{},scaledFontSize:value=>value*1.5})};
    if(path.includes('config/api'))return {initApiUrl:async()=>'/isolated-api'};
    if(path.includes('services/emailAuth'))return {isEmailChallenge,validateResetPassword,requestEmailAuth:async(base,action,fields)=>{calls.push([action,fields]);return request(action,fields);}};
    throw Error('Unexpected import '+path);
  }});
  vm.runInContext(source,context);
  const render=()=>{s=0;r=0;return context.exports.default({reset,route:{params:{challenge:initial}},navigation:{navigate:(...args)=>navigation.push(args),reset:args=>navigation.push(args)}});};
  return {render,calls,navigation,
    field(label,value){nodes(render()).find(node=>node.type==='AuthField'&&node.props.label===label).props.onChangeText(value);},
    button(label){return nodes(render()).find(node=>node.type==='AuthButton'&&node.props.label===label);}};
}

test('email request client validates challenge/session/reset responses and preserves retry feedback',async()=>{
  const response=body=>async()=>({ok:true,json:async()=>body});
  assert.equal((await requestEmailAuth('https://example.invalid/api','forgot',{},response(challenge))).challenge_id,challenge.challenge_id);
  assert.ok((await requestEmailAuth('https://example.invalid/api','verify',{},response(challenge))).error);
  assert.ok((await requestEmailAuth('https://example.invalid/api','reset',{},response({}))).error);
  assert.equal((await requestEmailAuth('https://example.invalid/api','reset',{},response({success:true}))).success,true);
  const limited=await requestEmailAuth('/api','resend',{},async()=>({ok:false,json:async()=>({error:'Please wait',retry_after:60})}));
  assert.equal(limited.retry_after,60);
  assert.ok((await requestEmailAuth('/api','forgot',{},async()=>{throw Error('offline');})).error);
});

test('reset validation keeps the bcrypt byte limit and rejects mismatched passwords',()=>{
  assert.match(validateResetPassword('short','short'),/6 characters/);
  assert.match(validateResetPassword('long-password','different'),/match/);
  assert.match(validateResetPassword('🔒'.repeat(19),'🔒'.repeat(19)),/72 bytes/);
  assert.equal(validateResetPassword('🔒'.repeat(18),'🔒'.repeat(18)),null);
});

test('verification submits only the challenge/code once, preserving error and retry states',async()=>{
  let finish;const pending=new Promise(resolve=>{finish=resolve;});
  const view=screen({verify:()=>pending});view.field('Verification code','123456');
  const submit=view.button('Verify email & continue').props.onPress;
  const first=submit();await submit();assert.equal(view.calls.length,1);
  assert.deepEqual(JSON.parse(JSON.stringify(view.calls[0][1])),{challenge_id:challenge.challenge_id,code:'123456'});
  assert.equal(view.button('Please wait…').props.busy,true);
  finish({error:'Code expired'});await first;
  assert.ok(nodes(view.render()).some(node=>node.type==='AuthNotice'&&node.props.message==='Code expired'));
  assert.equal(nodes(view.render()).find(node=>node.type==='AuthField').props.value,'123456');
});

test('resend replaces the challenge and clears old input, while cooldown and expiry control submission',async()=>{
  const replacement={...challenge,challenge_id:'abcd1234-1234-4567-8910-123456789abc',resend_at:new Date(Date.now()+60000).toISOString()};
  const view=screen({request:async()=>replacement});view.field('Verification code','123456');
  await view.button('Resend code').props.onPress();
  assert.equal(nodes(view.render()).find(node=>node.type==='AuthField').props.value,'');
  assert.ok(nodes(view.render()).some(node=>node.type==='AuthButton'&&node.props.label.startsWith('Resend code in')&&node.props.disabled));
  view.field('Verification code','654321');await view.button('Verify email & continue').props.onPress();
  assert.equal(view.calls.at(-1)[1].challenge_id,replacement.challenge_id);
  const expired=screen({initial:{...challenge,expires_at:new Date(Date.now()-1000).toISOString()}});
  assert.equal(expired.button('Verify email & continue').props.disabled,true);
});

test('password mismatch prevents requests; successful reset clears secrets and returns to sign in',async()=>{
  const view=screen({reset:true});view.field('Verification code','123456');view.field('New password','replacement-password');view.field('Confirm new password','mismatch');
  await view.button('Reset password').props.onPress();assert.equal(view.calls.length,0);
  view.field('Confirm new password','replacement-password');await view.button('Reset password').props.onPress();
  assert.equal(view.calls[0][0],'reset');assert.equal(view.calls[0][1].password,'replacement-password');
  assert.equal(nodes(view.render()).filter(node=>node.type==='AuthField').length,0);
  view.button('Return to sign in').props.onPress();
  assert.equal(view.navigation[0].routes[0].name,'Login');
});

test('forgot password validates email and opens reset with a server-confirmed generic challenge',async()=>{
  const view=screen({name:'ForgotPasswordScreen',request:async()=>({...challenge,message:'If an active campus account uses this email, a code has been sent.'})});
  view.field('School email','invalid');await view.button('Send reset code').props.onPress();assert.equal(view.calls.length,0);
  view.field('School email',' STUDENT@DNSC.EDU.PH ');await view.button('Send reset code').props.onPress();
  assert.equal(view.calls[0][1].email,'student@dnsc.edu.ph');assert.equal(view.navigation[0][0],'ResetPassword');
  assert.equal(view.navigation[0][1].challenge.challenge_id,challenge.challenge_id);
});
