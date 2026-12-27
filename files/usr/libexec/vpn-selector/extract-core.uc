import * as fs from 'fs';
// Input is the pinned, SHA-256-verified official ZIP. Extract only its xray entry.
let data=fs.readfile(ARGV[0]);
function u16(p) { return ord(data,p)+(ord(data,p+1)<<8); }
function u32(p) { return u16(p)+u16(p+2)*65536; }
let end=-1;
for(let p=length(data)-22;p>=length(data)-65557 && p>=0;p--) if(substr(data,p,4)=='PK\x05\x06'){end=p;break;}
if(end<0)die('ZIP directory not found');
let p=u32(end+16), count=u16(end+10), found=false;
for(let i=0;i<count;i++){
 if(substr(data,p,4)!='PK\x01\x02')die('Invalid ZIP directory');
 let name=substr(data,p+46,u16(p+28));
 if(name=='xray'){
  if(u16(p+10)!=8 || (u16(p+8)&1))die('Unexpected ZIP compression');
  let size=u32(p+20), usize=u32(p+24), start=u32(p+42);
  if(size>33554432||usize!=32637052||substr(data,start,4)!='PK\x03\x04')die('Invalid core entry');
  let payload=start+30+u16(start+26)+u16(start+28);
  if(payload+size>length(data))die('Truncated ZIP');
  let wrapped='\x1f\x8b\x08\x00\x00\x00\x00\x00\x00\x03'+substr(data,payload,size)+substr(data,p+16,4)+substr(data,p+24,4);
  if(!fs.writefile(ARGV[1],wrapped))die('Cannot write gzip');
  found=true;break;
 }
 p+=46+u16(p+28)+u16(p+30)+u16(p+32);
}
if(!found)die('Core missing');
