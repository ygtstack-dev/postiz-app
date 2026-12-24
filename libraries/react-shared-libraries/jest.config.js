module.exports = {
  displayName: 'react-shared-libraries',
  testEnvironment: '<rootDir>/jest.environment.js',
  rootDir: __dirname,
  testMatch: ['<rootDir>/src/**/*.spec.tsx'],
  transform: {
    '^.+\\.tsx?$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.spec.json' }],
  },
  moduleFileExtensions: ['ts', 'tsx', 'js', 'json'],
  coverageDirectory: '../../coverage/libraries/react-shared-libraries',
};
