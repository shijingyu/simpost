import { matches } from './fields.js';

self.onmessage = ({data: {pattern, texts}}) => {
  try {
    const regex = new RegExp(pattern, 'giu');
    self.postMessage({values: texts.map(text => matches(regex, text))});
  } catch {
    self.postMessage({error: '表达式无效，请检查括号和转义字符'});
  }
};
