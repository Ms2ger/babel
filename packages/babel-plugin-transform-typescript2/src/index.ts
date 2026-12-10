import { declare } from "@babel/helper-plugin-utils";
import syntaxTypeScript from "@babel/plugin-syntax-typescript";
import { generate } from "@babel/generator";
import type {
  PluginPass,
  types as t,
  Scope,
  NodePath,
  Visitor,
} from "@babel/core";
import { injectInitialization } from "@babel/helper-create-class-features-plugin";
import type { Options as SyntaxOptions } from "@babel/plugin-syntax-typescript";
// import isValidIdentifier from "../validators/isValidIdentifier.ts";

import transpileConstEnum from "./const-enum.ts";
import type { NodePathConstEnum } from "./const-enum.ts";
import transpileEnum from "./enum.ts";
import {
  GLOBAL_TYPES,
  isGlobalType,
  registerGlobalType,
} from "./global-types.ts";
import transpileNamespace, { getFirstIdentifier } from "./namespace.ts";
import {
  BlockStatement,
  classPrivateProperty,
  FunctionParameter,
  isArrayExpression,
  isArrayPattern,
  isArrowFunctionExpression,
  isAssignmentPattern,
  isBlockStatement,
  isClassMethod,
  isClassPrivateMethod,
  isClassPrivateProperty,
  isExportDeclaration, isExportDefaultDeclaration, isExpression, isFunction, isFunctionDeclaration, isFunctionExpression,
  isFunctionParameter,
  isIdentifier, isImportDefaultSpecifier, isImportExpression, isImportNamespaceSpecifier, isImportSpecifier,
  isLiteral,
  isMemberExpression,
  isNode,
  isNullLiteral,
  isNumericLiteral,
  isObjectExpression,
  isObjectMember,
  isObjectMethod,
  isObjectPattern,
  isObjectProperty,
  isPrivateName,
  isReturnStatement,
  isSpreadElement,
  isStringLiteral, isTemplateLiteral, isTSAsExpression, isTSFunctionType, isTSLiteralType, isTSParameterProperty, isTSPropertySignature, isTSTypeReference, isTSUndefinedKeyword, isTypeAnnotation, isTypeParameterDeclaration, isUnaryExpression, isValidIdentifier, isVoidPattern, privateName, stringLiteral, stringTypeAnnotation, tsBigIntKeyword, tsBooleanKeyword, tsDeclareFunction,
  TSLiteralType,
  tsLiteralType,
  tsMethodSignature,
  tsNeverKeyword,
  tsNullKeyword,
  tsNumberKeyword,
  tsPropertySignature,
  tsStringKeyword,
  TSType,
  tsTypeAnnotation,
  TSTypeAnnotation,
  tsTypeLiteral,
  TSTypeParameter,
  tsTypeParameterDeclaration,
  TSTypeParameterDeclaration,
  tsUndefinedKeyword,
  tsUnionType,
  TypeParameterDeclaration,
  variableDeclarator
} from "@babel/types";
// import { Identifier } from "../../babel-generator/src/node/parentheses.ts";
// import { ImportDeclaration } from "../../babel-generator/src/generators/modules.ts";

function isInType(path: NodePath) {
  switch (path.parent.type) {
    case "TSTypeReference":
    case "TSClassImplements":
    case "TSInterfaceHeritage":
    case "TSTypeQuery":
      return true;
    case "TSQualifiedName":
      return (
        // `import foo = ns.bar` is transformed to `var foo = ns.bar` and should not be removed
        path.parentPath.findParent(path => path.type !== "TSQualifiedName")!
          .type !== "TSImportEqualsDeclaration"
      );
    case "ExportSpecifier":
      return (
        // export { type foo };
        path.parent.exportKind === "type" ||
        // export type { foo };
        // @ts-expect-error: DeclareExportDeclaration does not have `exportKind`
        (path.parentPath as NodePath<t.ExportSpecifier>).parent.exportKind ===
          "type"
      );
    default:
      return false;
  }
}

// Track programs which contain imports/exports of values, so that we can include
// empty exports for programs that do not, but were parsed as modules. This allows
// tools to infer unambiguously that results are ESM.
const NEEDS_EXPLICIT_ESM = new WeakMap();
const PARSED_PARAMS = new WeakSet();

// A hack to avoid removing the impl Binding when we remove the declare NodePath
function safeRemove(path: NodePath) {
  const ids = path.getBindingIdentifiers();
  for (const name of Object.keys(ids)) {
    const binding = path.scope.getBinding(name);
    if (binding?.identifier === ids[name]) {
      binding.scope.removeBinding(name);
    }
  }
  path.opts.noScope = true;
  path.remove();
  path.opts.noScope = false;
}

function assertCjsTransformEnabled(
  path: NodePath,
  pass: PluginPass,
  wrong: string,
  suggestion: string,
  extra: string = "",
): void {
  if (pass.file.get("@babel/plugin-transform-modules-*") !== "commonjs") {
    throw path.buildCodeFrameError(
      `\`${wrong}\` is only supported when compiling modules to CommonJS.\n` +
        `Please consider using \`${suggestion}\`${extra}, or add ` +
        `@babel/plugin-transform-modules-commonjs to your Babel config.`,
    );
  }
}

export interface Options extends SyntaxOptions {
  /** @default true */
  allowNamespaces?: boolean;
  /** @default "React.createElement" */
  jsxPragma?: string;
  /** @default "React.Fragment" */
  jsxPragmaFrag?: string;
  onlyRemoveTypeImports?: boolean;
  optimizeConstEnums?: boolean;
}

type ExtraNodeProps = {
  declare?: unknown;
  accessibility?: unknown;
  abstract?: unknown;
  optional?: unknown;
  override?: unknown;
};

function ensureConstantTemplateLiteral(e: t.TemplateLiteral): string {
  if (e.expressions.length) {
    throw new Error(`Template literal with expressions not supported`)
  }
  // TODO: any edge cases?
  return e.quasis[0].value.raw;
}

function referenceToGlobalSymbol(key: t.Expression): t.Expression | undefined {
  if (!isMemberExpression(key)) {
    return undefined;
  }
  if (isIdentifier(key.object) && key.object.name === "Symbol") {
    // TODO: check this is a reference to the real Symbol
    // TODO: check the property is valid
    if (isPrivateName(key.property)) {
      return undefined;
    }
    return key.property;
  }
  if (isMemberExpression(key.object) &&
      isIdentifier(key.object.object) && key.object.object.name === "globalThis" &&
      isIdentifier(key.object.property) && key.object.property.name === "Symbol") {
    // TODO: check this is a reference to the real Symbol
    // TODO: check the property is valid
    if (isPrivateName(key.property)) {
      return undefined;
    }
    return key.property;
  }
  return undefined;
}

function getOnlyReturn(declaration: NodePath<t.Function>): NodePath<t.Expression> | undefined {
  let body: NodePath<t.BlockStatement | t.Expression> = declaration.get("body");
  if (body.isExpression()) {
    if (!declaration.isArrowFunctionExpression()) {
      throw new Error("How did this get here?")
    }
    return body;
  }
  const returns: NodePath<t.ReturnStatement>[] = [];
  body.traverse({
    Function(path) {
      path.skip();
    },
    ReturnStatement(path, state) {
      state.push(path);
    },
  }, returns);
  if (returns.length === 1) {
    const ret = returns[0];
    if (ret.parentPath !== body) {
      return undefined;
    }
    return ret.get("argument") ?? undefined;
  }
}

export default declare((api, opts: Options) => {
  // `@babel/core` and `@babel/types` are bundled in some downstream libraries.
  // Ref: https://github.com/babel/babel/issues/15089
  const { types: t, template, traverse } = api;

  api.assertVersion(REQUIRED_VERSION("^7.0.0-0 || ^8.0.0"));

  const JSX_PRAGMA_REGEX = /\*?\s*@jsx((?:Frag)?)\s+(\S+)/;

  const {
    allowNamespaces = true,
    jsxPragma = "React.createElement",
    jsxPragmaFrag = "React.Fragment",
    onlyRemoveTypeImports = false,
    optimizeConstEnums = false,
  } = opts;

  const classMemberVisitors = {
    field(
      path: NodePath<
        (t.ClassPrivateProperty | t.ClassProperty | t.ClassAccessorProperty) &
          ExtraNodeProps
      >,
    ) {
      const { node } = path;

      if (node.declare) {
        if (node.value) {
          throw path.buildCodeFrameError(
            `Fields with the 'declare' modifier cannot be initialized here, but only in the constructor`,
          );
        }
        if (!node.decorators) {
          path.remove();
        }
      } else if (node.definite) {
        if (node.value) {
          throw path.buildCodeFrameError(
            `Definitely assigned fields cannot be initialized here, but only in the constructor`,
          );
        }
      } else if (node.abstract) {
        path.remove();
      }
    },
    method({ node }: NodePath<t.ClassMethod | t.ClassPrivateMethod>) {
    },
    constructor(path: NodePath<t.ClassMethod>, classPath: NodePath<t.Class>) {
      // if (path.node.accessibility) path.node.accessibility = null;
      // Collects parameter properties so that we can add an assignment
      // for each of them in the constructor body
      //
      // We use a WeakSet to ensure an assignment for a parameter
      // property is only added once. This is necessary for cases like
      // using `transform-classes`, which causes this visitor to run
      // twice.
      const generatedProperties: t.ClassProperty[] = [];
      const { scope } = path;
      for (const paramPath of path.get("params")) {
        if (paramPath.isTSParameterProperty()) {
          const param = paramPath.node;
          const parameter = paramPath.get("parameter");
          if (PARSED_PARAMS.has(parameter.node)) continue;
          PARSED_PARAMS.add(parameter.node);
          let id = translateFunctionParameter(parameter);
          if (!isIdentifier(id)) {
            throw paramPath.buildCodeFrameError(
              "Parameter properties can not be destructuring patterns.",
            );
          }
          let newNode = t.classProperty(
            t.cloneNode(id),
            undefined,
            t.cloneNode(id.typeAnnotation)
          );
          newNode.accessibility = param.accessibility;
          newNode.readonly = param.readonly;
          generatedProperties.push(newNode);

          paramPath.replaceWith(id);
          scope.registerBinding("param", paramPath);
        }
      }
      classPath.node.body.body.unshift(
        ...generatedProperties
      )
    },
  };

  function translateTypeParameters(arg: TSTypeParameterDeclaration | TypeParameterDeclaration | null | undefined): TSTypeParameterDeclaration | null | undefined {
    if (isTypeParameterDeclaration(arg)) {
      // TODO
      throw new Error(`Unexpected Flow TypeParameterDeclaration ${arg}`);
    }
    return arg;
  }
  function translateTypeAnnotation(arg: t.TypeAnnotation | TSTypeAnnotation) : TSTypeAnnotation {
    if (isTypeAnnotation(arg)) {
      // TODO
      throw new Error(`Unexpected Flow TypeAnnotation ${arg}`);
    }
    return arg;
  }
  function translateFunctionParameter(path: NodePath<t.FunctionParameter>):
    (t.ArrayPattern | t.Identifier | t.ObjectPattern | t.RestElement) // TODO review - all of those?
  {
    if (isVoidPattern(path.node)) {
      throw new Error("Void patterns not supported");
    }
    if (isAssignmentPattern(path.node)) {
      if (!isIdentifier(path.node.left) && !isArrayPattern(path.node.left) && !isObjectPattern(path.node.left)) {
        throw path.buildCodeFrameError(`Assignment pattern in function parameter not supported with LHS of type ${path.node.left.type}`);
      }
      let typeAnnotation: t.TSTypeAnnotation | undefined;
      if (path.node.left.typeAnnotation) {
        typeAnnotation = translateTypeAnnotation(path.node.left.typeAnnotation);
      } else if (isIdentifier(path.node.left)) {
        let inferred = inferType(path.get("right"), InferApproach.Widen);
        if (!inferred) {
          throw path.buildCodeFrameError("Could not infer type from RHS of assignment pattern");
        }
        typeAnnotation = tsTypeAnnotation(inferred);
      } else {
        typeAnnotation = undefined;
      }
      path.replaceWith(path.node.left);
      path.node.optional = true;
      path.node.typeAnnotation = typeAnnotation;
    }
    if (!path.node.typeAnnotation) {
      throw path.buildCodeFrameError(`Explicit parameter type is required`);
    }
    // if (isIdentifier(param)) {
    //   return param;
    // }
    // throw new Error(`translateFunctionParameter found ${param.type}`)
    return path.node;
  }
  function inferFunctionType(declaration: NodePath<t.Function>, approach: InferApproach): [
      TSTypeParameterDeclaration | null | undefined,
      (t.ArrayPattern | t.Identifier | t.ObjectPattern | t.RestElement)[], // TODO review - all of those?
      t.TSTypeAnnotation | null | undefined
  ] {
    for (const param of declaration.get("params")) {
      if (!param.isFunctionParameter()) {
        throw param.buildCodeFrameError(`Unexpected parameter property`)
      }
    }
    let returnType;
    if (declaration.node.returnType) {
      returnType = translateTypeAnnotation(declaration.node.returnType);
    } else {
      // Seems to be unsupported, unsure why.
      if (!isObjectMethod(declaration.node) || approach !== InferApproach.Const) {
        let ret = getOnlyReturn(declaration);
        if (ret?.node) {
          let inferred = inferType(ret, InferApproach.Widen);
          console.log("inferred from return statement", inferred)
          if (inferred) {
            returnType = tsTypeAnnotation(inferred);
          }
        }
      }
    }
    const params: NodePath<t.FunctionParameter>[] = declaration.get("params");
    return [
      translateTypeParameters(declaration.node.typeParameters), // TODO test type parameters
      params.map(p => translateFunctionParameter(p)),
      returnType,
    ]
  }

  function isLiteralOrCloseEnough(e: NodePath<t.Expression>): t.Expression | undefined {
    // TODO: be more consistent about cloning
    if (isLiteral(e.node) && !isNullLiteral(e.node)) {
      if (isTemplateLiteral(e.node)) {
        return stringLiteral(ensureConstantTemplateLiteral(e.node));
      }
      return e.node;
    }
    if (isUnaryExpression(e.node)) {
      const {operator: op, argument: arg} = e.node;
      // TODO: These have been checked in inferType already.
      // Consider merging this code into inferType somehow.
      if (op === "+") {
        if (arg.type !== "NumericLiteral") {
          throw e.buildCodeFrameError(`Unary operator ${op} not supported with argument ${arg}`);
        }
        return t.cloneNode(arg);
      }
      if (op === "-") {
        if (arg.type !== "NumericLiteral" && arg.type !== "BigIntLiteral") {
          throw e.buildCodeFrameError(`Unary operator ${op} not supported with argument ${arg}`);
        }
        return t.cloneNode(e.node);
      }
      throw e.buildCodeFrameError(`Unary operator ${op} not supported`);
    }
    return undefined;
  }

  enum InferApproach {
    Default,
    Widen,
    Const,
  }
  function inferType(path: NodePath<t.Statement | t.Expression>, approach: InferApproach = InferApproach.Default): TSType | undefined {
    // console.log("inferType:", declaration)
    if (!path.node) {
      throw new Error("Missing declaration in inferType() " + new Error().stack)
    }
    // TODO: similar code elsewhere
    if (isTSAsExpression(path.node)) {
      const typeAnnotation = path.node.typeAnnotation;
      if (isTSTypeReference(typeAnnotation) && typeAnnotation.typeName.name === "const") {
        const inferred = inferType(path.get("expression"), InferApproach.Const);
        // console.log(inferred);
        return inferred;
      }
      return typeAnnotation;
    }
    if (isFunction(path.node)) {
      const [typeParameters, params, returnType] = inferFunctionType(path, approach);
      if (!returnType) {
        throw path.buildCodeFrameError(`Explicit return type is required`);
      }
      return t.tsFunctionType(
        typeParameters,
        params,
        returnType,
      )
    }

    if (isArrayExpression(path.node)) {
      if (approach !== InferApproach.Const) {
        throw path.buildCodeFrameError("Can't infer array type unless it's const")
      }
      let elementTypes: t.TSType[] = [];
      for (const elt of path.get("elements")) {
        if (elt.isSpreadElement()) {
          throw path.buildCodeFrameError("Can't infer array type with spread element")
        }
        let inferred = elt.node ? inferType(elt, approach) : tsUndefinedKeyword();
        if (!inferred) {
          throw path.buildCodeFrameError("Can't infer type for array element");
        }
        elementTypes.push(
          inferred
        );
      }
      let tupleType = t.tsTupleType(elementTypes);
      return t.tsTypeOperator(tupleType, "readonly");
    }

    switch (path.node.type) {
      case "TemplateLiteral": {
        if (approach === InferApproach.Widen) {
          return tsStringKeyword();
        }
        let string = ensureConstantTemplateLiteral(path.node);
        return tsLiteralType(stringLiteral(string));
      }
      case "UnaryExpression": {
        const {operator: op, argument: arg} = path.node;
        // These seem to be the only cases ts supports.
        if (op === "+") {
          if (arg.type !== "NumericLiteral") {
            throw path.buildCodeFrameError(`Unary operator ${op} not supported with argument ${generate(arg).code}`);
          }
          if (approach === InferApproach.Widen) {
            return tsNumberKeyword();
          }
          return tsLiteralType(t.cloneNode(arg));
        }
        if (op === "-") {
          if (arg.type !== "NumericLiteral" && arg.type !== "BigIntLiteral") {
            throw path.buildCodeFrameError(`Unary operator ${op} not supported with argument ${generate(arg).code}`);
          }
          if (approach === InferApproach.Widen) {
            return arg.type === "NumericLiteral" ? tsNumberKeyword() : tsBigIntKeyword();
          }
          return tsLiteralType(t.cloneNode(path.node));
        }
        throw path.buildCodeFrameError(`Unary operator ${op} not supported`);
      }
      case "StringLiteral": {
        if (approach === InferApproach.Widen) {
          return tsStringKeyword();
        }
        return tsLiteralType(t.cloneNode(path.node));
      }
      case "NumericLiteral": {
        if (approach === InferApproach.Widen) {
          return tsNumberKeyword();
        }
        return tsLiteralType(t.cloneNode(path.node));
      }
      case "BigIntLiteral": {
        if (approach === InferApproach.Widen) {
          return tsBigIntKeyword();
        }
        return tsLiteralType(t.cloneNode(path.node));
      }
      case "BooleanLiteral": {
        if (approach === InferApproach.Widen) {
          return tsBooleanKeyword();
        }
        return tsLiteralType(t.cloneNode(path.node));
      }
      case "NullLiteral": {
        return tsNullKeyword();
      }
      case "ObjectExpression": {
        let gettersAndSetters = getGettersAndSetters<t.ObjectMethod, t.ObjectMethod | t.ObjectProperty | t.SpreadElement>(
          path.get("properties"),
          (prop) => prop.isObjectMethod() ? prop : undefined
        );
        function f(
          path: NodePath<t.ObjectMethod>,
          typeParameters: t.TSTypeParameterDeclaration | null | undefined,
          params: t.FunctionParameter[],
          returnType: t.TSTypeAnnotation | null | undefined,
        ): undefined {
          console.log(`Setting updated types for ${generate(path.node).code}`)
          path.node.typeParameters = typeParameters;
          path.node.params = params;
          path.node.returnType = returnType;
        }

        inferGetterAndSetterTypes(
          path,
          gettersAndSetters,
          f,
        );
        let members = (path.get("properties") as NodePath<t.ObjectProperty | t.ObjectMethod | t.SpreadElement>[]).map((prop) => {
          // TODO factor out
          if (prop.isSpreadElement()) {
            throw new Error(`Object with spread assignment not supported`);
          }
          if (isPrivateName(prop.node.key)) {
            throw new Error(`Unexpected private name`);
          }
          let key = t.cloneNode(prop.node.key);
          let symbol;
          let computed = false;
          if (prop.node.computed) {
            if (isStringLiteral(key) || isTemplateLiteral(key)) {
              const id = isStringLiteral(key) ? key.value : ensureConstantTemplateLiteral(key);
              key = isValidIdentifier(id) ? t.identifier(id) : t.stringLiteral(id);
            } else if (isNumericLiteral(key)) {
              // Fine
            } else if (isUnaryExpression(key)) {
              // TODO compare similar code below
              const {operator: op, argument: arg} = key;
              // These seem to be the only cases ts supports.
              if (op !== "+" && op !== "-") {
                throw prop.buildCodeFrameError(`Unary operator ${op} not supported`);
              }
              if (arg.type !== "NumericLiteral") {
                throw prop.buildCodeFrameError(`Unary operator ${op} not supported with argument ${arg}`);
              }
              if (op === "+") {
                // Drop the `+` entirely
                key = t.cloneNode(arg);
              }
              if (op === "-") {
                key = t.cloneNode(key);
                computed = true
              }
            } else if ((symbol = referenceToGlobalSymbol(key))) {
              if (!isIdentifier(symbol)) {
                throw new Error(`Unexpected property key ${generate(key).code}`)
              }
              key = t.memberExpression(t.identifier("Symbol"), symbol);
              computed = true;
            } else {
              throw prop.buildCodeFrameError(`Unexpected property key ${generate(key).code}`)
            }
          }
          let signature;
          if (prop.isObjectMethod()) {
            let [typeParameters, params, returnType] = inferFunctionType(prop, approach)
            if (!returnType) {
              throw prop.buildCodeFrameError(`Explicit return type is required for method ${generate(key).code}`)
            }
            signature = tsMethodSignature(
              key,
              typeParameters,
              params,
              returnType,
            );
          } else {
            if (!prop.node.value) {
              console.log(key)
              throw 1;
            }
            const inferred = inferType(
              prop.get("value"),
              approach === InferApproach.Const ? InferApproach.Const : InferApproach.Widen // XXX check approach
            );
            if (!inferred) {
              throw prop.buildCodeFrameError(`Untyped property in object literal (${generate(key).code})`)
            }
            signature = tsPropertySignature(
              key,
              t.tsTypeAnnotation(inferred)
            );
            if (approach === InferApproach.Const) {
              signature.readonly = true;
            }
          }
          signature.computed = computed;
          return signature;
        })
        let literal = tsTypeLiteral(members);
        return literal;
      }
      case "Identifier": {
        if (path.node.name === "undefined") {
          let check = path.scope.getBinding("undefined");
          // TODO check it's real: You could use scope.hasBinding passing `noGlobals: true` to it
          console.log(`Found identifier undefined, binding=`, check)
          // console.log("all bindings:", path.scope.getAllBindings())
          // if (!check)
          return tsUndefinedKeyword();
        }
        break;
      }
      default: {
        break;
      }
    }

  }

  function translateClassMethod(
    path: NodePath<t.ClassMethod>,
    typeParameters: t.TSTypeParameterDeclaration | null | undefined,
    params: (t.TSParameterProperty | t.FunctionParameter)[],
    returnType: t.TSTypeAnnotation | null | undefined,
  ): t.TSDeclareMethod {
    const node = path.node;
    const key = path.get("key");
    if (node.computed) {
      // TODO verify if this is missing any allowed case.
      if (isLiteralOrCloseEnough(key)) {

      } else if (referenceToGlobalSymbol(key.node)) {

      } else {
        throw path.buildCodeFrameError(`Computed property name not supported on class method`);
      }
    }
    // Note: private methods will be replaced again in TSDeclareMethod.
    let newNode: t.TSDeclareMethod = t.tsDeclareMethod(
      // t.cloneNode(node.key),
      t.numericLiteral(1),
      t.cloneNode(typeParameters),
      node.accessibility === "private" ? [] : params,
      t.cloneNode(returnType)
    );
    newNode.key = t.cloneNode(key.node); // TODO avoiding validation issue because the `tsDeclareMethod` implementation doesn't support computed properties
    newNode.computed = node.computed; // TODO weird things happening with type annotation
    // TODO restrict keys like in ObjectExpression
    // console.log("~~~ClassMethod: ", node.key, node.accessibility === "private", newNode.returnType)
    newNode.kind = node.kind;
    newNode.static = node.static;

    // XXX What's the difference between these?
    newNode.access = node.access;
    newNode.accessibility = node.accessibility === "public" ? null : node.accessibility;
    return newNode;
  }


  function isReachableFromExport(id: string | undefined, scope: Scope) : boolean {
    console.log(`isReachableFromExport(${id})`)
    // console.log(scope)
    if (!id) {
      return false;
    }
    let binding = scope.getBinding(id);
    if (!binding) {
      // throw new Error(`Unexpected missing binding for id ${id}`);
      console.error(`Unexpected missing binding for id ${id}`);
      return true;
    }
    // console.log(`binding: referencePaths for ${id} are`, binding?.referencePaths)
    for (const ref of binding.referencePaths) {
      if (!isNode(ref.container)) {
        // TODO review
        continue;
      }
      if (ref.container.type === "ExportSpecifier") {
        return true;
      }
      if (ref.container.type === "TSTypeReference") {
        // FIXME implement
        continue;
        // FIXME bad perf likely
        // console.log(ref)
        // let parent = ref.parentPath.parentPath;
        // console.log("parent.type = ", parent.node.type)
        // console.log(`parent.scope === scope: ${parent.scope === scope}`)
        // return isReachableFromExport(parent.node.id.name, parent.scope)

        // FIXME ref.container.typeName.name is the
      }
      console.log("ref.container.type = ",ref.container.type)


    }

    return false;
  }
  function isExported(path: NodePath) {
    let parent: NodePath = path;
    let isExport = false, isDefaultExport = false;
    while ((parent = parent.parentPath)) {
      if (isExportDefaultDeclaration(parent.node)) {
        isDefaultExport = true;
        break;
      }
      if (isExportDeclaration(parent.node)) {
        isExport = true;
        break;
      }
    }
    // console.log(`isExport=${isExport}`)
    return [isExport, isDefaultExport];
  }

  function isSameExpression(a: t.Expression, b: t.Expression): boolean {
    function stringify(e: t.Expression): string | undefined {
      if (t.isIdentifier(e)) {
        return e.name;
      }
      if (t.isStringLiteral(e)) {
        return e.value;
      }
      if (t.isNumericLiteral(e)) {
        return String(e.value);
      }
      return undefined;
    }
    const astring = stringify(a), bstring = stringify(b);
    if (astring !== undefined && bstring !== undefined) {
      return astring === bstring;
    }
    const as = referenceToGlobalSymbol(a), bs = referenceToGlobalSymbol(b);
    if (as && bs && isSameExpression(as, bs)) {
      return true;
    }
    return false;
  }
  function getGettersAndSetters<T extends t.ObjectMethod | t.ClassMethod, U extends t.Node>(
    fields: NodePath<U>[],
    f: (v: NodePath<U>) => NodePath<T> | undefined
  ): [t.Expression, { get?: NodePath<T>, set?: NodePath<T> }][] {
    const gettersAndSetters: [t.Expression, { static: boolean, get?: NodePath<T>, set?: NodePath<T> }][] = [];
    for (const field of fields) {
      const child = f(field);
      if (!child) {
        continue;
      }
      const node = child.node;
      if (node.kind !== "get" && node.kind !== "set") {
        continue;
      }
      let found = false;
      let static_ = isClassMethod(node) ? node.static : false;
      for (const [key, methods] of gettersAndSetters) {
        if (methods.static === static_ && isSameExpression(key, node.key)) {
          found = true;
          if (node.kind === "get") {
            methods.get = child;
          } else {
            methods.set = child;
          }
        }
      }
      if (!found) {
        const methods: { static: boolean, get?: NodePath<T>, set?: NodePath<T> } = {
          static: static_
        };
        if (node.kind === "get") {
          methods.get = child;
        } else {
          methods.set = child;
        }
        gettersAndSetters.push([node.key, methods]);
      }

    }
    return gettersAndSetters;
  }
  function inferGetterAndSetterTypes<T extends t.ObjectMethod | t.ClassMethod | t.TSMethodSignature, U extends t.Node>(
    outerPath: NodePath,
    gettersAndSetters: [t.Expression, { get?: NodePath<T>, set?: NodePath<T> }][],
    f: (
      path: NodePath<T>,
      typeParameters: t.TSTypeParameterDeclaration | null | undefined,
      params: t.FunctionParameter[],
      returnType: t.TSTypeAnnotation | null | undefined,
    ) => undefined
  ) {
    for (const [_, methods] of gettersAndSetters) {
      let inferred: t.TSTypeAnnotation | t.TypeAnnotation /*TODO*/;
      if (methods.get && methods.set) {
        let returnType = methods.get.node.returnType;
        let paramType = (methods.set.node.params[0] as t.ArrayPattern | t.AssignmentPattern | t.Identifier | t.ObjectPattern | t.RestElement).typeAnnotation;
        if (returnType && paramType) {
          // TODO throw if mismatch
          inferred = returnType;
        } else if (returnType) {
          (methods.set.node.params[0] as t.ArrayPattern | t.AssignmentPattern | t.Identifier | t.ObjectPattern | t.RestElement).typeAnnotation =
            t.cloneNode(returnType);
            inferred = returnType;
        } else if (paramType) {
          methods.get.node.returnType = t.cloneNode(paramType);
          inferred = paramType;
        } else if (!methods.get.isTSMethodSignature()) {
          let inferred2 = inferFunctionType(methods.get, InferApproach.Default)[2];
          if (!inferred2) {
            // TODO: this points to the class/object. Maybe pointing at either getter or setter would be better.
            throw outerPath.buildCodeFrameError("At least one of getter and setter should have a type annotation");
          }
          inferred = inferred2;
          methods.get.node.returnType = inferred;
          (methods.set.node.params[0] as t.ArrayPattern | t.AssignmentPattern | t.Identifier | t.ObjectPattern | t.RestElement).typeAnnotation =
            t.cloneNode(inferred);
        } else {
          throw outerPath.buildCodeFrameError("At least one of getter and setter should have a type annotation");
        }
      } else if (methods.set) {
        let paramType = (methods.set.node.params[0] as t.ArrayPattern | t.AssignmentPattern | t.Identifier | t.ObjectPattern | t.RestElement).typeAnnotation;
        if (!paramType) {
          throw methods.set.buildCodeFrameError("Setter parameter should have a type annotation");
        }
        inferred = paramType;
      } else {
        let returnType = methods.get!.node.returnType;
        if (!returnType) {
          throw methods.get!.buildCodeFrameError("Getter should have a return type annotation");
        }
        inferred = returnType;
      }
      if (methods.get) {
        f(
          methods.get,
          /* TODO typeParameters */ null,
          [],
          inferred
        );
      }
      if (methods.set) {
        f(
          methods.set,
          /* TODO typeParameters */ null,
          [methods.set.node.params[0]],
          null
        );
      }
    }
  }

  const seen = new WeakSet();
  return {
    name: "transform-typescript2",
    inherits: syntaxTypeScript,

    visitor: traverse.explode({

      //"Pattern" alias doesn't include Identifier or RestElement.
      Pattern: visitPattern,
      Identifier: visitPattern,
      RestElement: visitPattern,


      // BlockStatement(path) {
      //   path.skip();
      // },
      Program: {
        enter(path, state) {
          // throw 7;
          const { file } = state;
          // console.log(file);
          let fileJsxPragma = null;
          let fileJsxPragmaFrag = null;
          const programScope = path.scope;

          if (!GLOBAL_TYPES.has(programScope)) {
            GLOBAL_TYPES.set(programScope, new Set());
          }

          if (file.ast.comments) {
            for (const comment of file.ast.comments) {
              const jsxMatches = JSX_PRAGMA_REGEX.exec(comment.value);
              if (jsxMatches) {
                if (jsxMatches[1]) {
                  // isFragment
                  fileJsxPragmaFrag = jsxMatches[2];
                } else {
                  fileJsxPragma = jsxMatches[2];
                }
              }
            }
          }

          let pragmaImportName = fileJsxPragma || jsxPragma;
          if (pragmaImportName) {
            [pragmaImportName] = pragmaImportName.split(".");
          }

          let pragmaFragImportName = fileJsxPragmaFrag || jsxPragmaFrag;
          if (pragmaFragImportName) {
            [pragmaFragImportName] = pragmaFragImportName.split(".");
          }

          // remove type imports
          for (let stmt of path.get("body") as Iterable<
            NodePath<t.Statement | t.Expression>
          >) {
            if (!(
              stmt.isImportDeclaration() ||
              stmt.isExportDeclaration() ||
              false
            )) {
              // stmt.remove(); // FIXME
            }
          }

        },
        exit(path) {
          // console.log(output);
          // path.node.body = output.filter(x => typeof x === "object");
          // if (
          //   path.node.sourceType === "module" &&
          //   NEEDS_EXPLICIT_ESM.get(path.node)
          // ) {
          //   // If there are no remaining value exports, this file can no longer
          //   // be inferred to be ESM. Leave behind an empty export declaration
          //   // so it can be.
          //   path.pushContainer("body", t.exportNamedDeclaration());
          // }
        },
      },
      EmptyStatement(path) {
        path.remove();
      },
      ImportDeclaration(path, state) {

        // let node;
        if (path.node.importKind === "type") {
          // node = path.node;
        } else {
          console.log('---ImportDeclaration---', generate(path.node).code)
          // console.log('---ImportDeclaration---', path.node.specifiers)
          const specifiers = path.node.specifiers.filter(sp => {
            let result = (() => {
              if (isImportDefaultSpecifier(sp)) {
                // TODO test more deeply
                return isReachableFromExport(sp.local.name, path.scope);
              }
              if (isImportNamespaceSpecifier(sp)) {
                // TODO test more deeply
                return isReachableFromExport(sp.local.name, path.scope);
              }
              if (isImportSpecifier(sp)) {
                return sp.importKind == "type" // how about "typeof"?
                  || isReachableFromExport(sp.local.name, path.scope);
              }
              throw new Error(`Unexpected specifier ${sp}`);
            })();
            console.log('---ImportDeclaration---', result);
            return result;
          });
          if (!specifiers.length) {
            path.remove();
            return;
          }
          let node = t.importDeclaration(specifiers, path.node.source, path.node.attributes);
          path.replaceWith(node);
          path.skip();
        }
      },
      // ImportDeclaration: {
      // },
      // ImportSpecifier(path, state) {
      // },
      ExportNamedDeclaration(path, state) {
      },

      ExportAllDeclaration(path) {
      },

      ExportSpecifier(path) {
      },

      ExportDefaultDeclaration: {
        enter(path) {
          function addExplicitVariable(declaration: TSLiteralType) {
            let id = t.identifier("_default");
            id.typeAnnotation = t.tsTypeAnnotation(
              declaration
            );
            let constDecl: t.VariableDeclarator = t.variableDeclarator(
              id,
              declaration.literal
            );
            let newConst = t.variableDeclaration("const", [
              constDecl
            ]);
            let newExport = t.exportDefaultDeclaration(t.identifier("_default"));
            path.replaceWithMultiple([
              newConst,
              newExport,
            ]);
            path.scope.registerBinding("const", path); // TODO check
          }
          let declaration = path.get("declaration");
          if (!declaration.isFunctionDeclaration()) {
            let inferred = inferType(declaration);
            if (inferred && isTSLiteralType(inferred)) {
              addExplicitVariable(inferred);
            }
          }
        },
        exit() {
        },
      },

      FunctionDeclaration: {
        enter(path) {
          const node = path.node;
          console.log(`---FunctionDeclaration ${path.node.id?.name}`)
          let [isExport, isDefaultExport] = isExported(path);
          console.log(`isExport=${isExport}`)
          if (!isExport && !isDefaultExport && !isReachableFromExport(path.node.id?.name, path.scope)) {
            console.log("    -- skipping")
            path.remove();
            return;
          }
          console.log("    -- not skipping")
          // dts("FunctionDeclaration", `function ${node.id?.name ?? ""}(): `);
          let [typeParameters, params, returnType] = inferFunctionType(path, InferApproach.Default);
          if (!returnType) {
            throw path.buildCodeFrameError(`Must declare the return type of function ${node.id?.name ?? ""}`);
          }
          let newNode = t.tsDeclareFunction(
            t.cloneNode(node.id),
            t.cloneNode(typeParameters),
            params,
            t.cloneNode(returnType)
          );
          if (!isDefaultExport) {
            newNode.declare = true;
          }
          path.replaceWith(newNode);

        },
        exit() {
        },
      },
      StringLiteral(path) {
      },
      TSTypeAnnotation(path) {
        // TODO not unreached
      },
      TSTypeAliasDeclaration(path) {
      },
      TSType({node}) {
      },
      TSDeclareFunction(path) {
        // TODO
      },
      TSTypeLiteral(path) {
        const gettersAndSetters = getGettersAndSetters(
          path.get("members"), (member) => member.isTSMethodSignature() ? member : undefined
        );
        console.log(gettersAndSetters)
        inferGetterAndSetterTypes(
          path,
          gettersAndSetters,
          (accessor, typeParameters, params, returnType) => {
            // .
            // const newNode = translateClassMethod(accessor, typeParameters, params, returnType);
            // accessor.replaceWith(newNode);
          },
        );
    },

      TSDeclareMethod(path) {
        let node = path.node;
        if (node.accessibility === "private") {
          if (node.kind === "method") {
            // Duplicated below
            let newNode = t.classProperty(
              t.cloneNode(node.key),
              undefined,
              undefined,
              /* todo decorators */ undefined,
              node.computed,
              node.static
            );
            newNode.accessibility = "private";
            path.replaceWith(newNode);
            return;
          }
          node.returnType = null;
        }
      },

      BlockStatement: {
        exit(path) {
          // console.log("BlockStatement", path.node.body)
          if (path.node.body.length) {
            path.replaceWithMultiple(path.node.body);
          } else {
            path.remove();
          }
        }
      },

      VariableDeclaration(path) {
        if (seen.has(path.node)) {
          return;
        }
        // TODO replace by liveness check
        const [isExport, isDefaultExport] = isExported(path);
        // console.log("VariableDeclaration:", generate(path.node).code);
        // console.log("VariableDeclaration: before=", path.node.declarations)
        for (const declPath of path.get("declarations")) {
          const decl = declPath.node;
          // TODO replace by liveness check
          if (!(isExport || isDefaultExport ||
              (isIdentifier(decl.id) && isReachableFromExport(decl.id.name, path.scope)))) {
            console.log(`Removing ${path.node.kind} ${decl.id.name}`)
            declPath.remove();
            continue;
          }
          if (!isIdentifier(decl.id)) {
            throw declPath.buildCodeFrameError(`Can't export ${path.node.kind} with non-identifier id`);
          }
          let init: t.Expression | undefined;
          let id = t.cloneNode(decl.id);
          if (decl.id.typeAnnotation) {
            init = undefined;
            id.typeAnnotation = t.cloneNode(decl.id.typeAnnotation);
          } else {
            if (!decl.init) {
              throw declPath.buildCodeFrameError(`Type annotation required for ${path.node.kind} ${decl.id.name}`);
            }
            const inferred = inferType(
              declPath.get("init"),
              path.node.kind === "const" ? InferApproach.Default : InferApproach.Widen
            );
            if (!inferred) {
              throw declPath.buildCodeFrameError(`Type annotation required for ${path.node.kind} ${decl.id.name}`);
            }
            // TODO clean up
            const initPath = declPath.get("init");
            if (isTSAsExpression(initPath.node) && isTSTypeReference(initPath.node.typeAnnotation) && initPath.node.typeAnnotation.typeName.name === "const") {
              // export declare const a: 7;
              id.typeAnnotation = t.tsTypeAnnotation(inferred);
              init = undefined;
            } else if (path.node.kind !== "const") {
              // export declare let a: 7;
              id.typeAnnotation = t.tsTypeAnnotation(inferred);
              init = undefined;
            } else {
              const e = isLiteralOrCloseEnough(initPath);
              if (e === undefined) {
                // export declare const a: 7;
                id.typeAnnotation = t.tsTypeAnnotation(inferred);
                init = undefined;
              } else {
                // export declare const a = 7;
                init = e;
              }
            }
          }
          let declarator = variableDeclarator(id, init ?? null);

          declPath.replaceWith(declarator);
        }
        if (!path.node) {
          console.log("VariableDeclaration: removed decl")
          return;
        }
        // let decl = t.variableDeclaration(path.node.kind, vars);
        path.node.declare = true;
        // path.replaceWith(decl);
        seen.add(path.node);
      },

      VariableDeclarator({ node }) {
        if (node.definite) node.definite = null;
      },

      TSIndexSignature(path) {
        path.remove();
      },

      ClassDeclaration(path) {
        const { node } = path;
        node.declare = true;
      },
      ClassProperty(path) {
        if (path.node.computed) {
          // TODO verify if this is missing any allowed case.
          let key = path.get("key");
          if (isLiteralOrCloseEnough(key)) {

          } else if (referenceToGlobalSymbol(key.node)) {

          } else {
            throw path.buildCodeFrameError(`Computed property name not supported on class property`);
          }
        }
        if (path.node.accessibility === "private") {
          path.node.typeAnnotation = null;
          path.node.value = null;
          return;
        }
        if (path.node.accessibility === "public") {
          path.node.accessibility = null;
        }
        if (!path.node.typeAnnotation) {
          const valuePath = path.get("value");
          if (!valuePath.node) {
            throw path.buildCodeFrameError("Found class property without type annotation or value")
          }
          if (path.node.readonly && !path.node.optional) {
            const newValue = isLiteralOrCloseEnough(valuePath);
            if (newValue !== undefined) {
              path.node.value = newValue;
              return;
            }
          }
          const value = valuePath.node;
          let inferred = inferType(valuePath,
            path.node.readonly ? InferApproach.Default : InferApproach.Widen);
          if (!inferred) {
            throw path.buildCodeFrameError("Found class property without type annotation")
          }
          if (path.node.optional) {
            if (isTSAsExpression(value)) {
              let typeAnnotation = value.typeAnnotation;
              // TODO: similar code elsewhere
              if (isTSTypeReference(typeAnnotation) && typeAnnotation.typeName.name === "const") {
                if (isObjectExpression(value.expression) || isArrayExpression(value.expression)) {
                  inferred = tsUnionType([inferred, tsUndefinedKeyword()]);
                }
              }
            } else {
              // This is very ad-hoc and may not actually make a difference.
              if (
                !isTSUndefinedKeyword(inferred) &&
                !isTSFunctionType(inferred) &&
                !isTemplateLiteral(value) &&
                !(isUnaryExpression(value) && value.operator === "+")
              ) {
                inferred = tsUnionType([inferred, tsUndefinedKeyword()]);
              }
            }
          }
          path.node.typeAnnotation = t.tsTypeAnnotation(inferred);
        }
        path.node.value = null;
      },
      ClassPrivateProperty(path) {
        // console.log("ClassPrivateProperty", path.node)
        if (path.node.key.id.name !== "private") {
          throw new Error("This should have been filtered out already");
        }
      },
      ClassPrivateMethod(path) {
        throw new Error("This should have been filtered out already");
      },

      ClassMethod(path) {
        const node: t.ClassMethodComputed | t.ClassMethodNonComputed = path.node;
        if ((node.kind === "get" || node.kind === "set")) {
          path.skip();
          return;
        }
        const [typeParameters, params, returnType] = inferFunctionType(path, InferApproach.Default);
        if (node.kind === "method" && !returnType && node.accessibility !== "private") {
          throw new Error(`Must declare the return type of method`);
        }
        const newNode = translateClassMethod(path, typeParameters, params, returnType);
        path.replaceWith(newNode);
      },
      StaticBlock(path) {
        path.remove();
      },

      Class: {
        enter(path) {
          const { node }: { node: typeof path.node & ExtraNodeProps } = path;
          let filtered = node.body.body.filter(field =>
            !isClassPrivateProperty(field) &&
            !isClassPrivateMethod(field)
          );
          let hasPrivate = node.body.body.length !== filtered.length;
          node.body.body = filtered;
          if (hasPrivate) {
            node.body.body.unshift(
              classPrivateProperty(
                privateName(t.identifier("private"))
              )
            )
          }

          // Similar to the logic in `transform-flow-strip-types`, we need to
          // handle `TSParameterProperty` and `ClassProperty` here because the
          // class transform would transform the class, causing more specific
          // visitors to not run.
          path.get("body.body").forEach(child => {
            if (child.isClassMethod() || child.isClassPrivateMethod()) {
              if (child.node.kind === "constructor") {
                classMemberVisitors.constructor(
                  // @ts-expect-error A constructor must not be a private method
                  child,
                  path,
                );
              } else {
                classMemberVisitors.method(child);
              }
            } else if (
              child.isClassProperty() ||
              child.isClassPrivateProperty() ||
              child.isClassAccessorProperty()
            ) {
              classMemberVisitors.field(child);
            }
          });
        },
        exit(path) {
          const gettersAndSetters: [t.Expression,
            { get?: NodePath<t.ClassMethod>, set?: NodePath<t.ClassMethod> }][] =
            getGettersAndSetters(
              path.get("body.body"),
              child => child.isClassMethod() ? child : undefined);
          // console.log(`class ${path.node.id?.name}:`, gettersAndSetters)
          inferGetterAndSetterTypes(
            path,
            gettersAndSetters,
            (accessor, typeParameters, params, returnType) => {
              const newNode = translateClassMethod(accessor, typeParameters, params, returnType);
              accessor.replaceWith(newNode);
            },
          );
          //   const getterOrSetter = gettersAndSetters.get(node.key);
          //   if (getterOrSetter) {
          //     if (getterOrSetter.kind === "get") {
          //       let returnType = getterOrSetter.returnType;
          //       let argumentType = node.returnType;
          //     }
          //   } else {
          //     // @ts-expect-error Argument of type 'ClassMethodComputed | ClassMethodNonComputed'
          //     // is not assignable to parameter of type 'ClassMethod & { kind: "get" | "set"; }'.
          //     gettersAndSetters.set(node.key, node);
          //   }

          // });

        },
      },
      // ObjectExpression: {
      //   enter() {},
      //   exit(path) {
      //     const gettersAndSetters: [t.Expression,
      //       { get?: NodePath<t.ClassMethod>, set?: NodePath<t.ClassMethod> }][] =
      //       getGettersAndSetters(
      //         path.get("properties"),
      //         child => child.isObjectMethod() ? child : undefined);
      //     // console.log(`class ${path.node.id?.name}:`, gettersAndSetters)
      //     inferGetterAndSetterTypes(
      //       path,
      //       gettersAndSetters,
      //       translateClassMethod,
      //     );

      //   }
      // },
      Function(path) {
        const { node } = path;
        console.log(generate(path.node).code)
        throw 7
        // TODO review
        // const params = node.params;
        // if (params.length > 0 && t.isIdentifier(params[0], { name: "this" })) {
        //   params.shift();
        // }
      },

      TSModuleDeclaration(path) {
        transpileNamespace(path, allowNamespaces);
      },

      TSInterfaceDeclaration(path) {
        // path.remove();
      },

      TSEnumDeclaration(path) {
      },

      TSImportEqualsDeclaration(
        path: NodePath<t.TSImportEqualsDeclaration>,
        pass,
      ) {
        // TODO
        const { id, moduleReference } = path.node;

        let init: t.Expression;
        let varKind: "var" | "const";
        if (t.isTSExternalModuleReference(moduleReference)) {
          // import alias = require('foo');
          assertCjsTransformEnabled(
            path,
            pass,
            `import ${id.name} = require(...);`,
            `import ${id.name} from '...';`,
            " alongside Typescript's --allowSyntheticDefaultImports option",
          );
          init = t.callExpression(t.identifier("require"), [
            moduleReference.expression,
          ]);
          varKind = "const";
        } else {
          // import alias = Namespace;
          init = entityNameToExpr(moduleReference);
          varKind = "var";
        }
        const newNode = t.variableDeclaration(varKind, [
          t.variableDeclarator(id, init),
        ]);

        path.replaceWith(newNode);

        path.scope.registerDeclaration(path);
      },
      TSExportAssignment(path, pass) {
        console.log(path);
        assertCjsTransformEnabled(
          path,
          pass,
          `export = <value>;`,
          `export default <value>;`,
        );
        path.replaceWith(
          template.statement.ast`module.exports = ${path.node.expression}`,
        );
      },

      TSTypeAssertion(path) {
        path.replaceWith(path.node.expression);
      },

      "TSAsExpression|TSSatisfiesExpression"(
        path: NodePath<t.TSAsExpression | t.TSSatisfiesExpression>,
      ) {
        let { node }: { node: t.Expression } = path;
        do {
          node = node.expression;
        } while (t.isTSAsExpression(node) || t.isTSSatisfiesExpression(node));
        path.replaceWith(node);
      },

      "TSNonNullExpression|TSInstantiationExpression"(
        path: NodePath<t.TSNonNullExpression | t.TSInstantiationExpression>,
      ) {
        path.replaceWith(path.node.expression);
      },
      ExpressionStatement(path) {
        path.remove();
      },


      // XXX
      CallExpression(path) {
        path.node.typeArguments = null;
      },

      OptionalCallExpression(path) {
        path.node.typeArguments = null;
      },

      NewExpression(path) {
        path.node.typeArguments = null;
      },

      JSXOpeningElement(path) {
        path.node.typeArguments = null;
      },

      TaggedTemplateExpression(path) {
        path.node.typeArguments = null;
      },
    }) satisfies Visitor<PluginPass>,
  };

  function entityNameToExpr(node: t.TSEntityName): t.Expression {
    if (t.isTSQualifiedName(node)) {
      return t.memberExpression(entityNameToExpr(node.left), node.right);
    }

    return node;
  }

  function visitPattern({
    node,
  }: NodePath<t.Identifier | t.Pattern | t.RestElement>) {
    // // @ts-expect-error typeAnnotation does not exist in VoidPattern
    // if (node.typeAnnotation) node.typeAnnotation = null;
    // if (t.isIdentifier(node) && node.optional) node.optional = null;
    // 'access' and 'readonly' are only for parameter properties, so constructor visitor will handle them.
  }

  function isImportTypeOnly({
    binding,
    programPath,
    pragmaImportName,
    pragmaFragImportName,
  }: {
    binding: Scope.Binding;
    programPath: NodePath<t.Program>;
    pragmaImportName: string;
    pragmaFragImportName: string;
  }) {
    for (const path of binding.referencePaths) {
      if (!isInType(path)) {
        return false;
      }
    }

    if (
      binding.identifier.name !== pragmaImportName &&
      binding.identifier.name !== pragmaFragImportName
    ) {
      return true;
    }

    // "React" or the JSX pragma is referenced as a value if there are any JSX elements/fragments in the code.
    const sourceFileHasJsx = t.traverseFast(programPath.node, node => {
      if (t.isJSXElement(node) || t.isJSXFragment(node)) {
        return t.traverseFast.stop;
      }
    });

    return !sourceFileHasJsx;
  }
}) as object;
