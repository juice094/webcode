//@ts-check

'use strict';

const path = require('path');

/** @typedef {import('webpack').Configuration} WebpackConfig **/

/**
 * Standalone headless bundle for non-VS Code hosts (e.g. the DSH plugin).
 * Inlines workspace code, runtime npm dependencies, and prompt markdown into a
 * single CommonJS file so a packed or git-subdirectory install needs no runtime
 * npm dependency resolution for private workspace packages like @webcode/shared.
 * @type {WebpackConfig}
 */
const headlessConfig = {
  target: 'node',
  mode: 'production',
  entry: './src/headless.ts',
  output: {
    path: path.resolve(__dirname, 'dist-headless'),
    filename: 'headless.js',
    libraryTarget: 'commonjs2',
    clean: true
  },
  node: {
    __dirname: false,
    __filename: false
  },
  externals: {
    vscode: 'commonjs vscode'
  },
  resolve: {
    extensions: ['.ts', '.js'],
    alias: {
      // Webpack inlines .md via asset/source below; the Node require.extensions
      // shim in markdownLoader.ts only applies to the tsc-compiled dev build.
      [path.resolve(__dirname, 'src/host/markdownLoader.ts')]: false
    }
  },
  module: {
    rules: [
      {
        test: /\.ts$/,
        exclude: /node_modules/,
        use: [{ loader: 'ts-loader' }]
      },
      {
        test: /\.md$/,
        type: 'asset/source'
      }
    ]
  },
  devtool: 'nosources-source-map',
  ignoreWarnings: [
    {
      module: /express[\\/]lib[\\/]view\.js/,
      message: /Critical dependency: the request of a dependency is an expression/
    }
  ],
  infrastructureLogging: {
    level: 'error'
  }
};

module.exports = [headlessConfig];
