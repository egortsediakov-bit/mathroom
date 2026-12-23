/* Regression tests for corrupted decimal fractions, URL/date formatting and false positive checks. */
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'..'),window={};
for(const file of ['js/xlsx-import-core-v100.js','js/math-check-v99.js'])
  vm.runInNewContext(fs.readFileSync(path.join(root,file),'utf8'),{window});
const xlsx=window.MathroomXlsxV100,check=window.MathroomMathCheckV99.check;
assert.equal(xlsx.formatMath('Вычислите: 2.5/4'),'Вычислите: \\(\\frac{2.5}{4}\\)');
assert.equal(xlsx.formatMath('Вычислите: 1/2.5'),'Вычислите: \\(\\frac{1}{2.5}\\)');
assert.equal(xlsx.formatMath('Решите: 2,5/4'),'Решите: \\(\\frac{2{,}5}{4}\\)');
assert.equal(xlsx.formatMath('Найдите 2,5/4'),'Найдите \\(\\frac{2{,}5}{4}\\)');
assert.equal(xlsx.formatMath('Ссылка: https://example.com/a/2'),'Ссылка: https://example.com/a/2');
assert.equal(xlsx.formatMath('Дата: 01/02/2026'),'Дата: 01/02/2026');
assert.equal(xlsx.formatMath('Вычислите: 2 1/6 − 5/9.'),'Вычислите: \\(2\\frac{1}{6} - \\frac{5}{9}\\).');
const template={template_id:'t',grade:6,topic:'Тема',template_text:'Вычислите {{n}}',answer_template:'{{n}}'};
for(const [raw,expected] of [[false,false],['false',false],[true,true],['true',true],[0,false],['0',false],[1,true],['1',true]]) {
  const result=xlsx.readTemplate({...template,variables_json:JSON.stringify([{name:'n',min:0,max:5,non_zero:raw}])});
  assert.equal(result.generatorReady,true);assert.equal(result.templateVars[0].non_zero,expected);
}
for(const [content,answer] of [['Вычислите 1 2 + 3','15'],['Вычислите 0^0','1'],['Решите уравнение: x^0+x=1','0'],['Решите уравнение: 0.0000000000001*x*x+x=1','1']]){
  assert.equal(check({content,answer}).status,'unsupported',content);
}
assert.equal(check({content:'Вычислите 0.0000000001',answer:'0'}).status,'unsupported');
assert.equal(check({content:'Вычислите 0.0000000001',answer:'0.0000000001'}).status,'unsupported');
assert.equal(check({content:'Вычислите 2 + 3',answer:'5'}).status,'match');
// Never mistake a negative answer for its positive magnitude.
for(const answer of ['-5','Ответ -5','Ответ-5','Ответ: -5','Ответ −5','Ответ —5','Ответ –5','x = -5','Ответ — -5']){
  const negative=check({content:'Вычислите: 2-7',answer});
  const positive=check({content:'Вычислите: 7-2',answer});
  assert.equal(negative.status,'match',answer);
  assert.equal(positive.status,'mismatch',answer);
  assert.equal(negative.numeric_given,-5,answer);
}
for(const answer of ['5','Ответ 5','Ответ: 5','Ответ — 5','x = 5']){
  assert.equal(check({content:'Вычислите: 7-2',answer}).status,'match',answer);
  assert.equal(check({content:'Вычислите: 2-7',answer}).status,'mismatch',answer);
}
console.log('PASS: decimal formatting, links/dates, template flag normalization, invalid math guard');
