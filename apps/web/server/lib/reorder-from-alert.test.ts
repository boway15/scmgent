import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isNetworkScopeSuggestion } from './reorder-from-alert.js';

describe('isNetworkScopeSuggestion', () => {
  it('treats null/empty region and platform as network scope', () => {
    assert.equal(isNetworkScopeSuggestion({}), true);
    assert.equal(isNetworkScopeSuggestion({ fulfillmentRegion: null, platform: null }), true);
    assert.equal(isNetworkScopeSuggestion({ fulfillmentRegion: '', platform: '  ' }), true);
  });

  it('rejects region or platform scoped suggestions', () => {
    assert.equal(
      isNetworkScopeSuggestion({ fulfillmentRegion: 'US', platform: null }),
      false,
    );
    assert.equal(
      isNetworkScopeSuggestion({ fulfillmentRegion: null, platform: 'Amazon' }),
      false,
    );
    assert.equal(
      isNetworkScopeSuggestion({ fulfillmentRegion: 'EU', platform: 'Shopify' }),
      false,
    );
  });
});
