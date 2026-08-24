# Test File Organization

Test files must be colocated with the source file they are testing.

Tests should be siblings of the implementation file.

For example:

```text
src/
  features/
    employees/
      EmployeeDashboard.tsx
      EmployeeDashboard.test.tsx

      components/
        EmployeeHeader.tsx
        EmployeeHeader.test.tsx

        EmployeeTable.tsx
        EmployeeTable.test.tsx

      hooks/
        useEmployeeFilters.ts
        useEmployeeFilters.test.ts

      services/
        employeeService.ts
        employeeService.test.ts

      helpers/
        employeeHelpers.ts
        employeeHelpers.test.ts
```

The same rule applies to shared code:

```text
src/
  hooks/
    employees/
      useEmployees.ts
      useEmployees.test.ts

  services/
    employees/
      employeeService.ts
      employeeService.test.ts

  helpers/
    employees/
      normalizeEmployee.ts
      normalizeEmployee.test.ts
```

Do not create centralized test directories such as:

```text
tests/
__tests__/
src/tests/
src/__tests__/
```

unless required by an existing framework, tool, or repository constraint.

## Test Naming

The test filename must match the filename being tested.

For React components:

```text
EmployeeDetails.tsx
EmployeeDetails.test.tsx
```

For TypeScript modules:

```text
employeeService.ts
employeeService.test.ts

employeeHelpers.ts
employeeHelpers.test.ts

useEmployees.ts
useEmployees.test.ts
```

Use `.test.tsx` when the test contains JSX.

Use `.test.ts` when the test does not contain JSX.

## Test Responsibility

Tests should focus on externally observable behavior rather than implementation details.

Prefer testing:

- expected user behavior
- business rules
- state transitions
- API interactions
- transformations
- validation behavior
- error scenarios
- important edge cases

Avoid tests that are tightly coupled to internal implementation details.

Tests should remain readable and clearly communicate the behavior being verified.

Test names should describe the expected behavior.

Prefer:

```ts
it("returns only active employees", () => {
  // ...
});

it("displays an error when the employee request fails", () => {
  // ...
});

it("disables editing when the employee is archived", () => {
  // ...
});
```

Avoid vague names such as:

```ts
it("works", () => {
  // ...
});

it("test employee", () => {
  // ...
});
```

## Testing Principle

Source code and its tests belong together.

When an implementation file is moved, its test should move with it.

When an implementation file is deleted, its test should also be reviewed and removed when no longer applicable.

Do not separate tests from the code they validate without a specific technical reason.
