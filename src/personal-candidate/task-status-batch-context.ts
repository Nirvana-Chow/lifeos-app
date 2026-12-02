'use client';
import {createContext} from 'react';
import type {PersonalBinding,PersonalCommand} from './client';
import type {BatchStatusOutcome,BatchStatusTarget} from './task-status-batch';

export type TaskStatusBatchAccess={
 binding:PersonalBinding;
 describe:(target:Pick<BatchStatusTarget,'id'|'revision'>)=>BatchStatusTarget|null;
 prepare:(target:BatchStatusTarget)=>PersonalCommand|null;
 submit:(target:BatchStatusTarget,command:PersonalCommand,recovery:boolean)=>Promise<BatchStatusOutcome>;
 ownsPending:(command:PersonalCommand)=>boolean;
 beforeStart:()=>boolean;
};
export const TaskStatusBatchContext=createContext<TaskStatusBatchAccess|null>(null);
