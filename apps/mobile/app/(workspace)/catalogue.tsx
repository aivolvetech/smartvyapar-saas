import { useEffect, useState } from 'react';
import type { ProductDto } from '@sv/shared-types';
import { useSession } from '../../src/session';
import { Button, Copy, Field, Heading, Loading, Notice, Panel, Screen } from '../../src/ui';

export default function Catalogue() {
  const { context, request } = useSession();
  const [query, setQuery] = useState(''),
    [search, setSearch] = useState(''),
    [offset, setOffset] = useState(0);
  const [result, setResult] = useState<{ items: ProductDto[]; total: number } | null>(null);
  const [error, setError] = useState(''),
    [loading, setLoading] = useState(false),
    [refresh, setRefresh] = useState(0);
  const allowed = Boolean(
    context?.grants.includes('products.read') && context.features.includes('product_catalog')
  );
  useEffect(() => {
    setResult(null);
    setError('');
    if (!context || !allowed) return;
    let active = true;
    setLoading(true);
    const params = new URLSearchParams({
      search,
      activeOnly: 'true',
      limit: '25',
      offset: String(offset)
    });
    void request<{ items: ProductDto[]; total: number }>(
      `/v1/tenants/${encodeURIComponent(context.tenantId)}/master-data/products?${params}`
    )
      .then((data) => {
        if (active) setResult(data);
      })
      .catch((cause) => {
        if (active)
          setError(cause instanceof Error ? cause.message : 'Products could not be loaded.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [context, allowed, request, search, offset, refresh]);
  return (
    <Screen title="Product catalogue" subtitle="Find products by name, SKU or barcode.">
      {!allowed ? (
        <Notice text="Your account needs product catalogue access. Contact your administrator." />
      ) : (
        <>
          <Field
            label="Search products"
            value={query}
            onChangeText={setQuery}
            autoCapitalize="none"
            returnKeyType="search"
            onSubmitEditing={() => {
              setSearch(query.trim());
              setOffset(0);
            }}
          />
          <Button
            label="Search catalogue"
            disabled={loading}
            onPress={() => {
              setSearch(query.trim());
              setOffset(0);
              setRefresh((value) => value + 1);
            }}
          />
          {loading && <Loading label="Loading authorized products…" />}
          {Boolean(error) && (
            <>
              <Notice error text={error} />
              <Button
                label="Retry loading products"
                secondary
                onPress={() => setRefresh((value) => value + 1)}
              />
            </>
          )}
          {result && (
            <>
              <Copy muted>
                {result.total} matching {result.total === 1 ? 'product' : 'products'} · Showing{' '}
                {result.items.length ? offset + 1 : 0}–{offset + result.items.length}
              </Copy>
              {!result.items.length && (
                <Notice text="No matching products. Try another name, SKU or barcode." />
              )}
              {result.items.map((product) => (
                <Panel key={product.id}>
                  <Heading>{product.name}</Heading>
                  <Copy>
                    {product.product_code}
                    {product.sku ? ` · ${product.sku}` : ''}
                  </Copy>
                  <Copy muted>
                    Unit: {product.base_uom_code ?? 'Not returned'}
                    {product.primary_barcode ? ` · Barcode: ${product.primary_barcode}` : ''}
                  </Copy>
                </Panel>
              ))}
              <Button
                label="Previous products"
                secondary
                disabled={loading || offset === 0}
                onPress={() => setOffset(Math.max(0, offset - 25))}
              />
              <Button
                label="Next products"
                secondary
                disabled={loading || offset + result.items.length >= result.total}
                onPress={() => setOffset(offset + 25)}
              />
            </>
          )}
        </>
      )}
    </Screen>
  );
}
