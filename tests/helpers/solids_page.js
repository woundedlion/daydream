import {createSolidsPage} from '../../src/workbench/solids/solids_state.js';

function fakePage(context) {
  const page = createSolidsPage(undefined);
  for (const [group, fields] of Object.entries(page)) {
    for (const key of Object.keys(fields)) {
      const stateField = group === 'doc' && ['base', 'ops'].includes(key)
        || group === 'view' && !['gateMsgTimer', 'reducedMotion'].includes(key);
      Object.defineProperty(fields, key, {
        configurable: true,
        get: () => stateField ? context.state?.[key] : context[key],
        set: value => { (stateField ? context.state : context)[key] = value; },
      });
    }
  }
  page.doc.parameterEdits ??= new Map();
  return page;
}

export function factoryHandlers(factory, context) {
  const page = fakePage(context);
  let methods;
  const actions = new Proxy({}, { get: (target, key) => key in context ? context[key] : methods?.[key] });
  const dependencies = Object.fromEntries(Object.entries(context).map(([key, value]) =>
    [key, typeof value === 'function' ? (...args) => context[key](...args) : value]));
  methods = factory(page, actions, dependencies);
  return methods;
}
