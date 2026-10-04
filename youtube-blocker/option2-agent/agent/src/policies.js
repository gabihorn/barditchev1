'use strict';

// Browser policies that turn off the browser's own DNS-over-HTTPS, so the hosts file is honored.
const { run } = require('./exec');

const POLICIES = [
  ['HKLM\\SOFTWARE\\Policies\\Google\\Chrome', 'DnsOverHttpsMode', 'REG_SZ', 'off'],
  ['HKLM\\SOFTWARE\\Policies\\Microsoft\\Edge', 'DnsOverHttpsMode', 'REG_SZ', 'off'],
  ['HKLM\\SOFTWARE\\Policies\\BraveSoftware\\Brave', 'DnsOverHttpsMode', 'REG_SZ', 'off'],
  ['HKLM\\SOFTWARE\\Policies\\Mozilla\\Firefox\\DNSOverHTTPS', 'Enabled', 'REG_DWORD', '0'],
  ['HKLM\\SOFTWARE\\Policies\\Mozilla\\Firefox\\DNSOverHTTPS', 'Locked', 'REG_DWORD', '1'],
];

// Locks SafeSearch on in the browsers (the hosts mappings cover the rest).
const SAFESEARCH_POLICIES = [
  ['HKLM\\SOFTWARE\\Policies\\Google\\Chrome', 'ForceGoogleSafeSearch', 'REG_DWORD', '1'],
  ['HKLM\\SOFTWARE\\Policies\\Microsoft\\Edge', 'ForceGoogleSafeSearch', 'REG_DWORD', '1'],
  ['HKLM\\SOFTWARE\\Policies\\Microsoft\\Edge', 'ForceBingSafeSearch', 'REG_DWORD', '2'],
  ['HKLM\\SOFTWARE\\Policies\\BraveSoftware\\Brave', 'ForceGoogleSafeSearch', 'REG_DWORD', '1'],
];

async function add(list) {
  for (const [key, name, type, value] of list) {
    await run('reg', ['add', key, '/v', name, '/t', type, '/d', value, '/f']);
  }
}

async function remove(list) {
  for (const [key, name] of list) {
    await run('reg', ['delete', key, '/v', name, '/f']).catch(() => {});
  }
}

const enforceBrowserPolicies = () => add(POLICIES);
const setSafeSearchPolicies = (on) => (on ? add(SAFESEARCH_POLICIES) : remove(SAFESEARCH_POLICIES));

async function removeBrowserPolicies() {
  await remove(POLICIES);
  await remove(SAFESEARCH_POLICIES);
}

module.exports = { enforceBrowserPolicies, setSafeSearchPolicies, removeBrowserPolicies };
