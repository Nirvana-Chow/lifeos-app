import type {AgentScope} from './scopes.ts';

export const namedTodoTopicScopes=Object.freeze(['todo:read','todo:write','organization:read','organization:write'] as const satisfies readonly AgentScope[]);
export const namedTodoTopicOperations=[
 {id:'createTodoWithTopicNames',method:'POST',path:'/v1/todos/named-topics',module:'todo',requiredScopes:namedTodoTopicScopes,
  description:'With explicit confirmation, resolve or create same-space labels and create one todo atomically.'},
 {id:'updateTodoWithTopicNames',method:'PATCH',path:'/v1/todos/{id}/named-topics',module:'todo',requiredScopes:namedTodoTopicScopes,
  description:'With explicit confirmation and expectedRevision, resolve or create same-space labels and update one todo atomically.'},
] as const;
export type NamedTodoTopicOperation=typeof namedTodoTopicOperations[number]['id'];
export const namedTodoTopicDependencies=Object.freeze({
 createTodoWithTopicNames:Object.freeze(['createOrganization','createTodo'] as const),
 updateTodoWithTopicNames:Object.freeze(['createOrganization','updateTodo'] as const),
});
export type NamedTodoTopicBinding=Readonly<{
 grantId:string;ownerId:string;spaceId:string;operationId:NamedTodoTopicOperation;
 requiredScopes:typeof namedTodoTopicScopes;
 requiredOperations:typeof namedTodoTopicDependencies[NamedTodoTopicOperation];
}>;
export type NamedTodoTopicApproval=NamedTodoTopicBinding&Readonly<{revision:number}>;

export type NamedTodoTopicAuthority=Readonly<{
 ready:()=>Promise<boolean>;
 readApproval:(binding:NamedTodoTopicBinding)=>Promise<NamedTodoTopicApproval|null>;
}>;

export function namedTodoTopicRoute(method:string,path:string){
 if(method==='POST'&&path===namedTodoTopicOperations[0].path)
  return {operation:namedTodoTopicOperations[0],id:null};
 const id=method==='PATCH'?/^\/v1\/todos\/([a-f0-9-]{36})\/named-topics$/.exec(path)?.[1]:undefined;
 return id?{operation:namedTodoTopicOperations[1],id}:null;
}

export function matchNamedTodoTopicApproval(binding:NamedTodoTopicBinding,proof:NamedTodoTopicApproval|null):NamedTodoTopicApproval|null{
 if(!proof||proof.grantId!==binding.grantId||proof.ownerId!==binding.ownerId||proof.spaceId!==binding.spaceId||
    proof.operationId!==binding.operationId||!Number.isInteger(proof.revision)||proof.revision<1||proof.revision>2147483647||
    !Array.isArray(proof.requiredScopes)||proof.requiredScopes.length!==binding.requiredScopes.length||
    binding.requiredScopes.some((scope,index)=>proof.requiredScopes[index]!==scope)||
    !Array.isArray(proof.requiredOperations)||proof.requiredOperations.length!==binding.requiredOperations.length||
    binding.requiredOperations.some((operation,index)=>proof.requiredOperations[index]!==operation))return null;
 return Object.freeze({...binding,revision:proof.revision});
}
