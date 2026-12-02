'use client';
import {createContext} from 'react';
import type {PersonalBinding,PersonalCommand} from './client';
import type {BatchStatus,BatchStatusOutcome,BatchStatusTarget} from './task-status-batch';

export type TaskStatusBatchAccess={
 binding:PersonalBinding;
 describe:(target:Pick<BatchStatusTarget,'id'|'revision'>,status:BatchStatus)=>BatchStatusTarget|null;
 prepare:(target:BatchStatusTarget,status:BatchStatus)=>PersonalCommand|null;
 submit:(target:BatchStatusTarget,command:PersonalCommand,recovery:boolean,status:BatchStatus)=>Promise<BatchStatusOutcome>;
 ownsPending:(command:PersonalCommand)=>boolean;
 beforeStart:()=>boolean;
};
export const TaskStatusBatchContext=createContext<TaskStatusBatchAccess|null>(null);
