/** Locale bundles for the plugin registry page. */

/** English copy; its keys define the dictionary. */
export const en = {
  title: 'Plugin registry',
  description: 'Install plugins from your own npm registry or mirror.',
  registry: 'Default npm registry',
  registryHint: 'For example http://localhost:4873/. Plugins and official add-ons are then installed from this address. Leave it empty to use the registry configured for npm on the machine running this app. If the registry needs a login, put its token in ~/.npmrc on that machine.',
  overridden: 'Overridden',
  reset: 'Reset to default',
  readOnly: 'This deployment stores settings read-only.',
  unavailable: 'The plugin manager is not loaded, so its registry cannot be changed right now.',
  save: 'Save',
  saving: 'Saving…',
  saveFailed: 'The address was not saved. It was left here for you to correct.',
  invalidRegistry: 'Enter an address starting with http:// or https://, without a user name, password, or query.',
}

/** Locale keys the page renders. */
export type PluginRegistryKey = keyof typeof en

/** Simplified Chinese copy. */
export const zh: Record<PluginRegistryKey, string> = {
  title: '插件安装源',
  description: '从你自己的 npm 源或镜像安装插件。',
  registry: '默认 npm 源',
  registryHint: '例如 http://localhost:4873/。之后插件和官方附加组件都从此地址安装。留空则使用运行本应用的机器上为 npm 配置的源。如果该源需要登录，请把令牌放在那台机器的 ~/.npmrc 中。',
  overridden: '已覆盖',
  reset: '恢复默认',
  readOnly: '本部署的设置为只读。',
  unavailable: '插件管理器当前未加载，暂时无法更改安装源。',
  save: '保存',
  saving: '保存中…',
  saveFailed: '地址没有保存，已保留供你修改。',
  invalidRegistry: '请输入以 http:// 或 https:// 开头的地址，不要包含用户名、密码或查询参数。',
}
