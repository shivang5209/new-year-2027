'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const target=path.resolve(process.argv[2]||'');
if(Number(process.versions.node.split('.')[0])<24){console.error('Node.js 24 or newer is required for this upgrade.');process.exit(1);}
for(const dep of ['qrcode','nodemailer']){try{require.resolve(dep,{paths:[target]});}catch{console.error('Missing '+dep+'. Run npm install inside '+target+' first.');process.exit(1);}}
const envFile=path.join(target,'.env');
const oldEnv=fs.existsSync(envFile)?fs.readFileSync(envFile,'utf8'):fs.existsSync(path.join(target,'.env.example'))?fs.readFileSync(path.join(target,'.env.example'),'utf8'):'';
const backup=path.join(target,'backup-before-v3-'+new Date().toISOString().replace(/[:.]/g,'-'));
fs.mkdirSync(backup,{mode:0o700});for(const name of ['server.js','public','.env','package.json','package-lock.json','party.sqlite','party.sqlite-wal','party.sqlite-shm']){const source=path.join(target,name);if(fs.existsSync(source))fs.cpSync(source,path.join(backup,name),{recursive:true});}
let env=oldEnv;
function get(k){const m=env.match(new RegExp('^\\s*'+k+'=(.*)$','m'));return m?m[1].trim().replace(/^["']|["']$/g,''):'';}
function set(k,v){const re=new RegExp('^\\s*'+k+'=.*$','m');env=re.test(env)?env.replace(re,k+'='+v):env.trimEnd()+'\n'+k+'='+v+'\n';}
let password=get('ORGANIZER_PASSWORD');const generated=!password||password.length<16||/replace|change-this|choose-a|your.password/i.test(password);
if(generated){password=crypto.randomBytes(18).toString('base64url');set('ORGANIZER_PASSWORD',password);}
if(!get('ORGANIZER_USERNAME'))set('ORGANIZER_USERNAME','organizer');
set('TICKET_PRICE_PAISE','30000');set('CURRENCY','INR');
if(!get('PORT'))set('PORT','3000');
set('SESSION_SECRET',crypto.randomBytes(32).toString('hex'));
fs.writeFileSync(envFile,env.trimEnd()+'\n',{mode:0o600});fs.chmodSync(envFile,0o600);
const sources=['server.js','public/index.html','public/app.js','public/style.css','public/organizer.html','public/organizer.js'];
for(const rel of sources){fs.mkdirSync(path.dirname(path.join(target,rel)),{recursive:true});fs.copyFileSync(path.join(__dirname,rel),path.join(target,rel));}
console.log('\nUpgrade installed. Your original files and database copies are backed up privately at:\n'+backup);
console.log('\nOrganizer username: '+get('ORGANIZER_USERNAME'));
if(generated)console.log('NEW organizer password (store privately): '+password);else console.log('Your existing organizer password was retained.');
console.log('\nStart: cd "'+target+'" && npm start');
console.log('Organizer: http://localhost:'+get('PORT')+'/organizer');
console.log('Configure SMTP before accepting real bookings. See README-UPGRADE.md in the downloaded upgrade folder.');
