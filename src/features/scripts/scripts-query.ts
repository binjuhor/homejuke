import { queryOptions } from '@tanstack/react-query';
import { call } from '../../api/client';

export const scriptsQuery = queryOptions({
  queryKey: ['scripts'],
  queryFn: async () => {
    // The classic UI asks for the same number at once.
    const { data } = await call('SCRIPT_LIST', { offset: 0, limit: 250, all: true });
    // Scripts copied in by hand may not declare any inputs.
    return data.map(({ name, metadata: { order, arguments: inputs = [], file = '', version = 0 } }) => ({
      name,
      order,
      inputs,
      file,
      version,
    }));
  },
});
