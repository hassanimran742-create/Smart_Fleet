// Entry shim. Using a local index.js (rather than the workspace-fragile
// "node_modules/expo/AppEntry.js" path) makes Metro's module resolution
// find the hoisted expo package in any monorepo layout.
import { registerRootComponent } from 'expo';
// [launch] The driver app's background location task must be defined when the bundle loads, before any
// screen: Android may run it with no screen at all (src/hooks/driverLocationTask.ts). The shop app defines none.
import './src/hooks/driverLocationTask';
import App from './App';

registerRootComponent(App);
