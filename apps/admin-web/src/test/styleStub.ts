/**
 * What a stylesheet import (`import './cylinders.css'`) reads as in the website's unit tests (package.json
 * `jest.moduleNameMapper`): nothing. Vite loads the real ones; never imported by the app.
 */
const styles: Record<string, string> = {};
export default styles;
